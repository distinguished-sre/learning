---
layout: lesson
title: "CloudNativePG: PostgreSQL-оператор"
topic: 9
lesson: "9.5"
time: "3 ч"
---

## Зачем это нужно

Ты уже гонял PostgreSQL (базу данных, где «Заметки» хранят свои таблицы) в StatefulSet и делал по крону `pg_dump`, то есть выгрузку всей базы в один файл ([урок 5.5](../05-kubernetes/05-storage-statefulset-postgres.md)). У такой схемы три дыры:

- Умер под с primary (главным экземпляром, куда пишут), и второй экземпляр никто не поднимет и не назначит главным. База лежит, пока ты не вмешаешься.
- Восстановление придётся вспоминать по памяти: какой файл, какой командой, в какую базу.
- Бэкапы лежат в том же кластере, что и база. Умер кластер, умерли и они.

В логе приложения первая дыра выглядит так:

```text
ERROR db: connection refused (postgres:5432)
```

Эти дыры закрывает оператор (operator): программа внутри Kubernetes, которая знает, как эксплуатировать конкретную систему. Ты пишешь в YAML «хочу две копии базы и бэкап каждую ночь», а он настраивает репликацию, переключает на запасной экземпляр и снимает копии.

Два слова, которые будут везде. **Репликация** (replication) это когда база постоянно копирует свои изменения на второй экземпляр, и его можно назначить главным. **Бэкап** (backup) это отдельная копия на случай ошибок людей и потери всего сразу.

Осторожно: у CNPG (CloudNativePG, оператор из этого урока) есть ресурс `Cluster`, и это не кластер Kubernetes, а **одна база с её копиями**.

На дежурстве это выглядит так. Ночью упал узел с primary или кто-то удалил диск с данными. Бизнес спрашивает, сколько простоять и сколько данных потеряем. Я в такой момент смотрю, какой под главный, свежа ли реплика и восстанавливался ли кто-нибудь из бэкапа хоть раз. Оператор делает большую часть сам, а проверять итог тебе.

Шаг проекта (версия приложения 0.7.0):

- В `notes-gitops` появляется `Cluster notes-db`, приложение ходит в `notes-db-rw.notes.svc:5432`.
- Пароль к базе приходит из Vault через ESO ([урок 9.2](02-vault-k8s-eso.md)).
- Бэкапы уходят в MinIO, отдельное хранилище файлов.
- StatefulSet `postgres` и CronJob `pg-backup` удалены.

## Что нужно знать

- [Урок 5.5: хранилище и StatefulSet с PostgreSQL](../05-kubernetes/05-storage-statefulset-postgres.md): PVC (запрос на диск), почему БД не Deployment, `pg_dump` из пода.
- [Урок 5.8: Job, CronJob, DaemonSet](../05-kubernetes/08-jobs-cronjob-daemonset.md): CronJob `pg-backup`, который мы сегодня заменим.
- [Урок 6.4: управляемые сервисы](../06-cloud/04-managed-services.md): что даёт облачная БД и чего оператору не хватает.
- [Урок 9.2: Vault и External Secrets Operator](02-vault-k8s-eso.md): пароль БД в Vault, `ExternalSecret`.
- [Урок 9.3: GitOps, Flux](03-gitops-flux.md): `HelmRelease`, `dependsOn`, всё меняется коммитом.
- [Урок 9.4: cert-manager](04-cert-manager-tls.md): паттерн «CRD плюс контроллер» ты уже видел.

## Картина целиком

Представь дежурного инженера с инструкцией: «Всегда держи две копии базы, главную и запасную. Каждую ночь делай бэкап. Сломалась главная, назначь главной запасную и заведи новую запасную». Он не спит и, как только видит расхождение с инструкцией, исправляет его. Оператор и есть такой инженер, только программа, а инструкция это ресурс `Cluster`.

```mermaid
flowchart LR
    %% look file: G1 | watch: OP | data: DB M | app: APP | main: OP
    subgraph G["git notes-gitops"]
        G1["cnpg-cluster.yaml<br>cnpg-secret.yaml, cnpg-backup.yaml"]
    end
    G1 -->|"Flux"| OP["Оператор CNPG<br>следит за базой"]
    OP -->|"создаёт и чинит"| DB["База notes-db<br>главная и запасная копия"]
    APP["Приложение notes"] -->|"notes-db-rw"| DB
    DB -->|"копии"| M["Хранилище копий<br>MinIO"]
```

Приложение знает один адрес, `notes-db-rw`, и не знает, какой под сейчас главный.

## Теория

### Почему базу в Kubernetes нельзя просто «запустить»

Приложение без памяти (stateless) убил, запустил такое же, и ничего не потерялось. База это приложение с памятью (stateful): данные лежат на диске, и у экземпляров есть роли, один главный, остальные копии.

StatefulSet из [урока 5.5](../05-kubernetes/05-storage-statefulset-postgres.md) даёт поду постоянное имя (`postgres-0`) и постоянный диск (PVC, «заявка на диск»). Но про PostgreSQL он ничего не знает: кто главный, насколько отстала копия, точно ли старый главный перестал писать. Диск повреждён, под не стартует, и StatefulSet будет пытаться бесконечно. Добавь рядом ещё два пода-копии, и ничего не изменится: никто не скажет одному из них «теперь главный ты». Простой продлится, пока человек не проснётся.

Вот та же ночь в выводе команд:

```text
$ kubectl get pods -n notes
NAME                     READY   STATUS             RESTARTS      AGE
notes-6d8f7b9c4-x2k7p    1/1     Running            0             2d
notes-6d8f7b9c4-q9wlz    0/1     Running            14 (30s ago)  2d
postgres-0               0/1     CrashLoopBackOff   6 (45s ago)   10m

$ kubectl logs notes-6d8f7b9c4-q9wlz -n notes --tail=1
ERROR db: connection refused (postgres:5432)
```

**Как читать вывод:** единственный под `postgres-0` в `CrashLoopBackOff` (падает и перезапускается по кругу), а под приложения `q9wlz` из-за этого перезапускается (14 раз).

Осторожно: Kubernetes следит за тем, что под жив, а не за тем, что база правильно устроена. Под может быть Running, а база внутри в режиме «только чтение».

> **Главное:** StatefulSet возвращает под и диск, но не знает про роли, отставание реплик и безопасное переключение.
{: .key}

### Оператор: CRD плюс контроллер

Оператор кладёт знания «как эксплуатировать PostgreSQL» в программу, которая работает круглосуточно. Состоит он из двух кусочков.

1. **CRD** (Custom Resource Definition, «описание собственного типа ресурса») добавляет в API Kubernetes новый тип, здесь `Cluster` в группе `postgresql.cnpg.io`. Такой паттерн ты видел в [уроке 9.4](04-cert-manager-tls.md) с `Certificate`.
2. **Контроллер** (controller) это под, который в бесконечном цикле согласования (reconcile loop) читает желаемое из `spec`, смотрит на фактическое и устраняет разницу.

```mermaid
flowchart LR
    %% look file: SP | warn: FACT
    SP["spec: instances: 2<br>что хочу"] --> CMP["Сравнить"]
    CMP --> FACT["Фактически 1 под"]
    FACT --> ACT["Создать notes-db-2"]
    ACT --> EV["Событие<br>под умер, изменился spec"]
    EV --> CMP
```

Например, в `spec` стоит `instances: 2`, а есть только `notes-db-1`. Контроллер создаёт диск и под `notes-db-2` и настраивает его репликой. Ты удалил этот под, и он создаст его снова. Ты поставил `instances: 3`, появится третий. «Создай под» ты не говорил ни разу, только описал, что должно быть.

CNPG не использует StatefulSet, а сам управляет подами и дисками. Так он может выбрать, какую реплику повысить, и не ждать упорядоченного старта. Каждый инстанс (instance, один экземпляр базы) это свой под со своим PVC. Оператор ставится один раз на кластер Kubernetes (Helm-чарт `cloudnative-pg` через `HelmRelease`), а базы описываются в тех namespace, где нужны.

Осторожно: оператор это не «продвинутый Helm». Helm один раз превращает шаблоны в манифесты и уходит, а оператор остаётся и работает всё время.

> **Главное:** оператор это CRD плюс контроллер в бесконечном цикле согласования.
{: .key}

### Репликация и WAL: откуда у запасного экземпляра данные

Бухгалтер ведёт журнал, а помощник в соседней комнате слушает по громкой связи и переписывает каждую запись в свою копию. Упал бухгалтер в обморок, у помощника почти всё есть. «Почти», потому что последнюю фразу он мог не дослушать.

PostgreSQL перед изменением таблицы записывает описание изменения в журнал WAL (write-ahead log: сначала в журнал, потом в таблицы), чтобы после аварии проиграть его и прийти в согласованное состояние. Реплика (replica, копия только для чтения) подключена к primary и получает WAL потоком. Это потоковая репликация (streaming replication), и отстаёт реплика обычно на доли секунды.

По умолчанию репликация **асинхронная**: primary отвечает клиенту «записано», не дожидаясь реплики. Это быстро, но есть цена. Клиент вставил заметку 4 и получил «ок», а primary умер раньше, чем запись дошла до реплики. Реплику повысили, записи 4 на ней нет.

Сколько данных можно потерять, называют RPO (recovery point objective). У асинхронной репликации он не строго ноль. RPO и RTO (время восстановления) подробнее в [уроке 10.3](../10-capstone/03-backup-dr-capacity.md).

Когда primary пропал, оператор:

1. замечает это по пробам и своему соединению;
2. выбирает реплику, получившую больше всего WAL;
3. повышает её до primary (promote);
4. переставляет Service `notes-db-rw` на новый под;
5. вернувшийся старый под делает репликой нового главного.

Обычно это занимает от нескольких секунд до полуминуты. Аварийное переключение называется **failover**. А **switchover** это плановое, по твоей просьбе (например, перед обновлением узла): реплика сначала получает всё, поэтому потерь нет.

Осторожно: реплика не заменяет бэкап. Ошибочный `DROP TABLE` честно доедет до неё за доли секунды.

<details markdown="1">
<summary>Для любопытных: как получить RPO ноль и не потерять всё вместе с узлом</summary>

Чтобы записи не терялись, репликацию делают синхронной: primary отвечает «записано», только когда запись подтвердила хотя бы одна реплика. В CNPG это блок `spec.postgresql.synchronous` (например, `method: any` и `number: 1`; в старых версиях `minSyncReplicas` и `maxSyncReplicas`). Цена двойная: каждая запись ждёт сеть до реплики, а если подтверждать некому, запись останавливается. Поэтому так делают там, где потеря одной записи дороже простоя.

Ещё экземпляры должны жить на разных узлах (в проде и в разных зонах), иначе смерть узла заберёт обоих. CNPG по умолчанию мягко просит планировщик разнести поды (`podAntiAffinity` по имени узла), строгое правило и зоны задают в `spec.affinity` и `topologySpreadConstraints`. В проде обычно берут минимум 3 инстанса: при потере одного остаются и главный, и запасной. В нашем kind два рабочих узла, разнесение видно в колонке `NODE` у `kubectl -n notes get pods -o wide`, а зон там нет.

</details>

> **Главное:** реплика получает WAL потоком и защищает от смерти машины, но не от ошибки человека, и RPO у асинхронной репликации не ноль.
{: .key}

> **Проверь понимание:** почему после failover может пропасть заметка, на которую приложение уже получило ответ «создана»?

<details markdown="1">
<summary>Ответ</summary>

Репликация асинхронная: primary подтвердил запись, не дожидаясь реплики. Если он умер до отправки, повышенная реплика этой записи не содержит.

</details>

### Сервисы rw, ro и r: один адрес вместо имён подов

Главный под может переехать с `notes-db-1` на `notes-db-2`. Пропиши приложению имя пода, и после failover оно будет стучаться в реплику. Поэтому адрес берут у Service ([урок 5.3](../05-kubernetes/03-services-dns.md)): он выбирает поды по меткам, а CNPG вешает на каждый под метку с ролью.

| Service | Куда ведёт | Для чего |
|---|---|---|
| `notes-db-rw` | только primary | запись и чтение, его использует приложение |
| `notes-db-ro` | только реплики | тяжёлые запросы «только чтение», отчёты |
| `notes-db-r` | любой инстанс | чтение, когда всё равно откуда |

`rw` это read-write, `ro` read-only, `r` read.

```mermaid
flowchart LR
    %% look app: APP | net: SVC | data: A B | main: SVC
    APP["приложение"] --> SVC["notes-db-rw<br>ClusterIP 10.96.201.33, селектор: роль = primary"]
    SVC -->|"до failover"| A["notes-db-1 [primary]<br>notes-db-2 [replica]"]
    SVC -.->|"после failover"| B["notes-db-2 [primary]<br>notes-db-1 [replica]"]
```

При failover ClusterIP не меняется, меняется только endpoint (адрес пода, куда реально идёт трафик). Открытые соединения при этом рвутся, и приложение должно переподключиться.

Осторожно: «любой» сервис не подойдёт. Запись через `notes-db-ro` завершится ошибкой `cannot execute INSERT in a read-only transaction`.

> **Главное:** приложение ходит в `notes-db-rw`, а оператор сам переставляет, кто за ним стоит.
{: .key}

### Бэкапы: базовая копия плюс WAL в объектное хранилище

От «удалил таблицу» и «миграция испортила данные» спасают копии, из которых можно вернуться в прошлое, и лежать они должны отдельно от базы. Видов два.

- **Логический** (`pg_dump`): содержимое таблиц в SQL-файле. Прост и переносим между версиями, но показывает базу на один момент, а на больших базах медленный. Так работал твой CronJob `pg-backup` из урока 5.8.
- **Физический**: копия самих файлов базы (base backup, базовая копия) плюс непрерывная архивация WAL.

CNPG делает физический бэкап инструментом Barman в виде плагина Barman Cloud (плагин это дополнение к оператору, ставится отдельно). Он периодически снимает базовую копию, а каждый готовый сегмент WAL сразу отправляет в объектное хранилище, о котором следующий раздел. Из копии и WAL можно восстановить состояние на любой момент между копией и последним сегментом. Это PITR (point-in-time recovery, восстановление на момент времени).

Описывается это тремя ресурсами:

- `ObjectStore`: куда класть (`destinationPath`, `endpointURL`, ключи) и сколько хранить (`retentionPolicy`); `Cluster` подключает его в разделе `plugins`;
- `ScheduledBackup`: расписание базовых копий;
- `Backup`: разовая копия по запросу.

WAL уходит вне расписания, непрерывно. Поэтому RPO здесь измеряется секундами и минутами, а не сутками, как у ночного CronJob.

Например, в 14:03 кто-то выполнил `DROP TABLE notes`, а последняя копия снята в 03:00. Восстанавливаешь новый кластер на `14:02:59`: берётся копия, поверх неё проигрывается WAL и останавливается перед удалением. Ночной `pg_dump` вернул бы состояние 03:00 и потерял 11 часов.

В расписании CNPG шесть полей, первое секунды, а не пять, как в обычном cron ([урок 1.7](../01-linux/07-bash-in-ops.md)). `"0 0 3 * * *"` это секунда 0, минута 0, час 3, любой день месяца, месяц и день недели, то есть каждый день в 03:00.

> **Прикинь сам:** что значит `"0 30 2 * * 1"` в `ScheduledBackup`?
{: .predict}

Каждый понедельник в 02:30:00.

```yaml
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: minio-store
  namespace: notes
spec:
  # хранить бэкапы 7 дней
  retentionPolicy: "7d"
  configuration:
    destinationPath: s3://cnpg-backups/
    endpointURL: http://minio.minio.svc:9000
    s3Credentials:
      accessKeyId: {name: minio-creds, key: ACCESS_KEY_ID}
      secretAccessKey: {name: minio-creds, key: ACCESS_SECRET_KEY}
    wal:
      compression: gzip
```

Осторожно: бэкап на диске рядом с базой умирает вместе с машиной. В нашем kind MinIO стоит в том же кластере, это сознательное упрощение: защита есть от логических ошибок, но не от потери всего кластера. В проде бакет находится в другом ЦОДе или облаке.

<details markdown="1">
<summary>Если увидишь в чужом кластере: старый способ бэкапа</summary>

Со старыми версиями оператора бэкап описывали прямо в `Cluster`, блоком `barmanObjectStore`, без `ObjectStore` и `plugins`. Этот способ объявлен устаревшим, поэтому в наших манифестах его нет.

```yaml
spec:
  backup:
    retentionPolicy: "7d"
    barmanObjectStore:
      destinationPath: s3://cnpg-backups/notes-db
      endpointURL: http://minio.minio.svc:9000
      s3Credentials:
        accessKeyId: {name: minio-creds, key: ACCESS_KEY_ID}
        secretAccessKey: {name: minio-creds, key: ACCESS_SECRET_KEY}
```

Переезд на плагин это правка манифестов: `ObjectStore` с теми же адресом и ключами, `plugins` в `Cluster`, метод `plugin` в бэкапах.

</details>

> **Главное:** базовая копия плюс непрерывный WAL дают восстановление на любой момент, а бэкап рядом с базой умирает вместе с ней.
{: .key}

> **Проверь понимание:** что лучше после случайного `DROP TABLE` в 14:03: ночной `pg_dump` или базовая копия плюс WAL?

<details markdown="1">
<summary>Ответ</summary>

Базовая копия плюс WAL: восстанавливаешь новый кластер на 14:02:59. С ночным дампом потеряешь всё, что произошло после ночи.

</details>

### Объектное хранилище S3: куда уезжают копии

Это как автоматическая камера хранения: сдал вещь, получил адрес ячейки, по нему забрал. Дописать что-то в лежащую вещь нельзя, объект кладут и заменяют целиком.

В **объектном хранилище** (object storage) есть **бакеты** (bucket, «корзины» вроде `cnpg-backups`), а в них **объекты**, то есть файлы с именем-путём. **S3** это придуманный Amazon протокол поверх HTTP: создать бакет, положить объект, скачать его. S3-совместимых хранилищ много (AWS S3, Yandex Object Storage, MinIO), поэтому у CNPG меняются только адрес (`endpointURL`) и ключи (`ACCESS_KEY_ID` как логин, `ACCESS_SECRET_KEY` как пароль).

```mermaid
flowchart LR
    %% look app: B | data: M
    B["CNPG (Barman)<br>базовая копия, файл WAL"] -->|"HTTP PUT, ключи доступа"| M["S3-хранилище (MinIO)<br>бакет cnpg-backups: notes-db/base, notes-db/wals"]
```

Без `endpointURL` программа пойдёт в настоящий AWS, не найдёт там такого бакета и получит ошибку доступа.

Осторожно: бакет это не каталог на диске, доступ к нему идёт по HTTP и ключам. А MinIO не база данных, он лишь хранит файлы.

> **Главное:** S3 это протокол по HTTP, поэтому CNPG работает с любым совместимым хранилищем, а `endpointURL` выбирает сервер.
{: .key}

### Как приложение подключается к базе: из чего состоит адрес

Когда приложение не может подключиться, виновата почти всегда одна из частей адреса. Целиком это **строка подключения** (connection string, DSN): `postgresql://пользователь:пароль@хост:порт/база`.

```mermaid
flowchart LR
    %% look file: D
    D["Строка подключения<br>postgresql://notes:пароль@notes-db-rw.notes.svc:5432/notes"] --> U["пользователь: notes"]
    D --> PW["пароль: из Secret"]
    D --> H["хост: notes-db-rw.notes.svc"]
    D --> PO["порт: 5432"]
    D --> DB["база: notes"]
```

Хост это имя Service с namespace, порт `5432` стандартный для PostgreSQL, а баз на одном сервере может быть несколько. Пароль приходит из Secret переменной окружения ([урок 5.6](../05-kubernetes/06-config-secrets.md)), в git его нет.

Каждая ошибка указывает на свою часть:

| Что пишет приложение | Где искать |
|---|---|
| `could not translate host name` | хост: опечатка в имени Service или не тот namespace |
| `Connection refused` | хост найден, но на порту никто не слушает (под не готов, нет главного) |
| `password authentication failed` | пароль: Secret устарел или пароль в Vault сменили; хост и порт верны |
| `database "notes" does not exist` | база: сервер жив, а такой базы нет |

> **Главное:** ошибка подключения почти всегда в одной из частей адреса, и каждая даёт свой текст ошибки.
{: .key}

### Как читать состояние кластера: kubectl cnpg status

`kubectl cnpg status notes-db -n notes` (плагин CNPG для `kubectl`) за минуту показывает, есть ли главный, отстаёт ли реплика и идёт ли архивация WAL. Вывод ниже сокращён, пояснения справа мои:

```text
Cluster Summary
  Name:              notes-db          кто это
  Namespace:         notes             где лежит
  Primary instance:  notes-db-1        кто сейчас главный
  Status:            Cluster in healthy state   общий итог
  Instances:         2                 сколько должно быть
  Ready instances:   2                 сколько готово

Continuous Backup status (Barman Cloud Plugin)
  First Point of Recoverability: ...   самый ранний момент, на который можно откатить
  Working WAL archiving: OK            WAL уезжает в S3

Instances status
  notes-db-1  primary  ...             роль каждого пода
  notes-db-2  replica  ...  lag        отставание реплики
```

Читай сверху вниз. Если у `Working WAL archiving` не `OK`, а `Failing` (или долго висит `Starting Up`), проверяй адрес S3 и ключи: WAL копится на диске primary, потому что отправить его некуда. Если даты в `First Point of Recoverability` нет (прочерк или сообщение, что окна восстановления нет), базовой копии нет и восстанавливаться не из чего.

Осторожно: живые поды ещё не значат, что бэкапы в порядке. Это разные блоки.

> **Главное:** живость подов и работа архивации WAL проверяются в разных блоках, смотри оба.
{: .key}

### Секреты и bootstrap: как база получает пароль и стартовые данные

`bootstrap` в `Cluster` описывает, как появляется первый инстанс. Вариант `initdb` создаёт пустую базу (`database: notes`) и роль-владельца (`owner: notes`). Вариант `recovery` поднимает кластер из бэкапа. Есть ещё `initdb.import` для переноса из другого сервера, но мы сделаем `pg_dump` и `psql` руками, чтобы видеть каждый шаг.

Пароль владельца берётся из Secret типа `kubernetes.io/basic-auth` с ключами `username` и `password`. Этот Secret создаёт `ExternalSecret` из Vault ([урок 9.2](02-vault-k8s-eso.md)), поэтому в git пароля нет ([урок 9.1](01-secrets-problem-vault.md)). Не задашь Secret, и CNPG сам сгенерирует пароль в `notes-db-app`, но тогда источник правды не Vault.

Порядок такой: ESO создаёт Secret `notes-db-app`, оператор запускает короткий Job `notes-db-1-initdb` (файлы базы, роль, база), потом стартует `notes-db-1`, а за ним `notes-db-2` копирует с него данные.

Осторожно: смена пароля в Vault не меняет его в базе. ESO обновит Secret, а пароль роли внутри PostgreSQL останется старым, пока его не поменяют `ALTER ROLE` или средствами оператора.

> **Главное:** `initdb` создаёт пустую базу, `recovery` поднимает из бэкапа, а смена пароля в Vault не меняет роль в PostgreSQL.
{: .key}

> **Проверь понимание:** что будет, если `Cluster` применился раньше, чем ESO создал `notes-db-app`?

<details markdown="1">
<summary>Ответ</summary>

Инициализация не сможет прочитать Secret: под не стартует, в событиях будет ошибка про отсутствующий Secret. Когда ESO его создаст, оператор на следующем цикле продолжит. Порядка внутри одной Kustomization Flux не задаёт, а `ExternalSecret` и `Cluster` у нас вместе в `apps/notes`. `dependsOn` нужен для другого: чтобы CRD оператора и Vault были готовы раньше ступени `apps`.

</details>

### Что оператор создаёт внутри: под, диск, Secret, Service

Когда что-то ломается, причину ищут в одном из объектов, которые появились из `Cluster`:

```mermaid
flowchart TD
    %% look app: P1 P2 | data: D1 D2 SE CE | net: SV | main: C
    C["Cluster notes-db<br>instances: 2"] --> P1["Pod notes-db-1"] --> D1["PVC notes-db-1<br>диск 2Gi, данные PostgreSQL"]
    C --> P2["Pod notes-db-2"] --> D2["PVC notes-db-2"]
    C --> SV["Service<br>notes-db-rw, -ro, -r"]
    C --> SE["Secret notes-db-app<br>пароль владельца, через ESO"]
    C --> CE["Secret для шифрования<br>сертификаты notes-db-ca, notes-db-server"]
    C --> PDB["PodDisruptionBudget<br>не даёт просто так выселить primary"]
```

В поде работает не «голый» PostgreSQL: его запускает программа оператора `instance manager`. Она отвечает на пробы ([урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)), сообщает о состоянии базы и по команде повышает или понижает роль. Рядом в поде стоит сайдкар (вспомогательный контейнер) `plugin-barman-cloud`, он отправляет WAL и копии в хранилище.

Данные лежат на PVC, а не в поде. Удалил под, оператор создаст новый и подключит тот же диск. Удалил под вместе с PVC реплики, оператор заведёт новый диск и скопирует на него данные с primary по сети, а не из бэкапа. Потерял диск primary, главной станет реплика.

> **Главное:** данные лежат на PVC: удаление пода безопасно, удаление PVC уничтожает данные инстанса.
{: .key}

### Обновления и размер диска

- **Минорное обновление** (`18.5` на `18.6`): меняешь `imageName` в `Cluster`. Оператор обновляет поды по очереди: сначала реплики, потом primary. По умолчанию (`primaryUpdateMethod: restart`) primary перезапускается на месте, а с `switchover` роль сначала переходит на уже обновлённую реплику. Короткий разрыв соединений клиенты увидят в любом случае.
- **Мажорное обновление** (`17` на `18`): формат файлов на диске меняется, простой заменой образа не обойтись. Нужен отдельный план с репетицией на копии из бэкапа.
- **Диск**: увеличиваешь `storage.size`. Если класс хранилища разрешает расширение (`allowVolumeExpansion`), PVC расширится без остановки базы. Уменьшить диск нельзя.

Осторожно: на боевой базе не меняют тег «посмотреть». Сначала свежий бэкап и репетиция на копии.

> **Главное:** минорное обновление идёт с реплик, primary обновляется последним, диск можно расширять, но не уменьшать.
{: .key}

### Как проверить, что бэкап настоящий

Бэкапа нет, пока из него не восстановились. Ломаются они скучно: истёк ключ, переполнился бакет, сменился адрес, а тревоги нет. Проверок три уровня.

1. **Статус.** `kubectl get backup` показывает `completed` или `failed`, `kubectl cnpg status notes-db` показывает архивацию WAL и последнюю успешную копию.
2. **Алерты** по метрикам CNPG на возраст последнего бэкапа и последней архивации. Алерт «бэкап старше 26 часов» ловит тихую поломку расписания.
3. **Учебное восстановление** (restore drill): раз в квартал поднять кластер из бэкапа, сверить число строк и записать, сколько это заняло. Это задание 4.

Ещё есть правило «3-2-1»: 3 копии данных, на 2 разных носителях, 1 в другом месте. У нас primary, реплика и MinIO, но «другое место» пока условное.

Вот чем опасна тихая поломка. MinIO переехал, а в `endpointURL` остался старый адрес. WAL копится на диске primary: PostgreSQL не удаляет сегменты, пока они не заархивированы. Диск на 2Gi заполнится, и primary остановится. Поэтому, если у primary растёт диск, первым делом проверяй архивацию.

Осторожно: `completed` у базовой копии не значит, что работает и архивация WAL. Это два независимых процесса.

> **Главное:** бэкап настоящий, когда проверены статус, алерты на возраст и учебное восстановление, причём копия и WAL отдельно.
{: .key}

### Поведение приложения при failover

Половина «ложных» инцидентов после переключения это клиент, который не умеет переподключаться. Приложение обычно держит пул (набор заранее открытых соединений), и при failover они все обрываются. Правильный клиент выкидывает мёртвое соединение, открывает новое к тому же `notes-db-rw` и повторяет запрос с паузой. Неправильный отвечает 500, пока его не перезапустят.

Например, primary умер в 10:00:00, реплику повысили к 10:00:10. Приложение с повторами теряет запросы за эти секунды и восстанавливается само.

> **Прикинь сам:** когда в той же истории восстановится приложение без повторов, с пулом соединений?
{: .predict}

Само не восстановится: мёртвые соединения останутся в пуле до рестарта пода. Время простоя решит не база, а то, когда кто-то это заметит.

Вторая ловушка это проба `/readyz`, которая заглядывает в базу. Напомню: по liveness Kubernetes перезапускает контейнер, по readiness убирает под из Service, а startup даёт медленному приложению время на старт ([урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)). Если `/readyz` зависит от базы, при failover она падает у всех подов сразу. Все они уходят из Service, и снаружи вместо ошибок на часть запросов получается 502 или 503 на все.

Поэтому в readiness кладут то, без чего этот под не обслужит запрос сам, а внешние зависимости обычно нет (или осознанно). Делают две ручки: `/readyz` без обращения к базе для Kubernetes и глубокую проверку, например `/health/deep` с `select 1`, для мониторинга.

> **Главное:** после failover восстанавливаться должна не только база, но и клиент.
{: .key}

### Миграция и вопрос «стоит ли БД в Kubernetes»

Мигрируем так: остановить запись, снять дамп старой базы, залить в новую, сверить число строк, переключить приложение и только потом удалить старое. Запись останавливают первой, иначе всё, что записано после дампа, пропадёт. Значит, нужно окно простоя (приложение уводят в 0 реплик). Флаг `--no-owner` у `pg_dump` не пишет в дамп владельцев объектов: владельцем станет роль, от которой заливаешь.

Если простой недопустим, есть логическая репликация PostgreSQL (публикация и подписка): новая база догоняет старую на ходу, а приложение переключают за секунды. А `bootstrap.initdb.import` копирует данные сам, но запись на это время всё равно останавливают.

Держать базу в Kubernetes удобно: тот же GitOps, та же автоматизация, нет отдельной платформы. Зато хранилище, обновления и бэкапы на тебе, и качество зависит от дисков и сети кластера. Управляемая облачная БД ([урок 6.4](../06-cloud/04-managed-services.md)) снимает это за деньги. Нет людей на эксплуатацию БД, бери управляемый сервис.

> **Главное:** мигрируют в порядке остановка записи, дамп, заливка, проверка, переключение, удаление, а решение «база в Kubernetes» зависит от людей на эксплуатацию.
{: .key}

## Практика

Конфигурации оператора, хранилища бэкапов и Cluster возьми за основу из примеров. В своей схеме найди, где приложение получает адрес и пароль БД, где хранятся данные и куда уходит резервная копия. Внутренности оператора можно отложить; проверь переключение primary и восстановление в новый кластер, не ограничиваясь статусом `Ready`.

Предполагается кластер `kind-notes` из урока 9.3 с Flux, Vault, ESO и cert-manager. Репозиторий `notes-gitops` склонирован в `~/notes-gitops`.

Все задания, кроме первого шага с MinIO, выполняются в `kubectl` и в git-репозитории `notes-gitops`. Ещё нужен плагин CNPG для `kubectl` (команда `kubectl cnpg ...`, без него не будет `kubectl cnpg status`). На Ubuntu проще всего через krew, менеджер плагинов `kubectl` (если krew не стоит, установка описана на krew.sigs.k8s.io, после неё каталог `~/.krew/bin` должен быть в `PATH`). На macOS можно через Homebrew: `brew install kubectl-cnpg`.

```bash
kubectl krew install cnpg
kubectl cnpg version
```

Команда `version` печатает версию плагина (строка с `Version`) и, когда оператор уже стоит в кластере, его версию тоже. Если версия напечатана, плагин работает; точный вид строк зависит от релиза.

### Если у тебя 8 ГБ

Два инстанса PostgreSQL плюс MinIO лишние. Поставь `instances: 1` в `cnpg-cluster.yaml`. Failover в задании 3 не получится, вместо него убей под и посмотри, как оператор его пересоздаёт и подключает тот же PVC. Остальные задания не меняются.

### Задание 1. Оператор через Flux и MinIO для бэкапов

**Цель:** поставить CNPG v1.30.1 как `HelmRelease` и поднять MinIO в namespace `minio` под бэкапы.

**Предскажи:** сколько новых CRD появится после установки оператора: 0, 1 или больше? И в каком namespace они видны?

<details markdown="1">
<summary>Ответ</summary>

Больше одного: `clusters`, `backups`, `scheduledbackups`, `poolers` и другие. CRD кластерные, namespace у типа нет, у объектов есть.

</details>

**Шаги:**

1. Добавь оператор в инфраструктуру. Файл описывает три объекта: namespace `cnpg-system` (отдельный, чтобы оператор жил отдельно от приложений), `HelmRepository` (откуда Flux берёт чарты, раз в час `interval: 1h` проверяет обновления индекса) и `HelmRelease` (что и с какими настройками поставить, урок 9.3):

```bash
cd ~/notes-gitops
mkdir -p infrastructure/controllers/cnpg
cat > infrastructure/controllers/cnpg/release.yaml <<'YAML'
apiVersion: v1
kind: Namespace
metadata:
  name: cnpg-system
---
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata:
  name: cnpg
  namespace: cnpg-system
spec:
  interval: 1h
  url: https://cloudnative-pg.github.io/charts
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: cnpg
  namespace: cnpg-system
spec:
  interval: 10m
  chart:
    spec:
      chart: cloudnative-pg
      # чарт 0.29.1 ставит оператор v1.30.1
      version: "0.29.1"
      sourceRef:
        kind: HelmRepository
        name: cnpg
  install:
    crds: CreateReplace
  upgrade:
    crds: CreateReplace
YAML
cat > infrastructure/controllers/cnpg/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - release.yaml
YAML
```

Разбор ключевого: `chart.spec.version: "0.29.1"` закрепляет версию чарта (она ставит оператор v1.30.1; соответствие чарта и оператора сверь на странице проекта при обновлении). `install.crds: CreateReplace` и `upgrade.crds: CreateReplace` - явная страховка: у многих чартов CRD лежат в каталоге `crds/`, и Helm при обновлении их не трогает (новый оператор упирается в старую схему ресурсов), а Flux по этой политике заменяет. У чарта CNPG CRD лежат в `templates` и обновляются обычным апгрейдом, но явная политика ничего не портит. Оператор при этом ставится в `cnpg-system`, а базы будут в `notes`.

2. Подключи каталог в `infrastructure/controllers/kustomization.yaml` (добавь строку `- cnpg` в `resources`).
3. Поднимай MinIO для бэкапов. MinIO это S3-совместимое хранилище, которое можно запустить одним подом. Сначала namespace и Secret с паролем администратора: `$(openssl rand -base64 24)` подставляет в команду 24 случайных байта в base64, это пароль; `--from-literal` кладёт значение в Secret без файла. Это допущение стенда: пароль MinIO создан руками и в git не попадает. В проде такой Secret ведут через ESO из Vault, как пароль базы в задании 2. Версию образа закрепляем тегом, не `latest`: `quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z`. Честная пометка: репозиторий сообщества MinIO больше не развивается (статус проверь на GitHub), образы не обновляются; для лаборатории это годится, в продакшене нужен S3 облака или поддерживаемый аналог (Garage, SeaweedFS, форк). Если образа на quay.io у тебя нет, возьми другой тег этого образа со страницы quay.io/minio/minio.

```bash
kubectl create namespace minio
kubectl -n minio create secret generic minio-creds \
  --from-literal=rootUser=minio \
  --from-literal=rootPassword="$(openssl rand -base64 24)"
```

4. Манифест MinIO: диск (PVC 2Gi), Deployment с одним подом и Service `minio`. Разбор: `strategy: Recreate` не запускает новый под, пока не остановлен старый (диск `ReadWriteOnce` нельзя подключить к двум подам сразу); `args: ["server", "/data"]` запускает сервер MinIO с каталогом данных `/data`; `MINIO_ROOT_USER` и `MINIO_ROOT_PASSWORD` берутся из Secret `minio-creds`; `readinessProbe` не пускает трафик, пока MinIO не готов. Применяем руками, не через git: это допущение стенда, как и пароль:

```bash
kubectl apply -f - <<'YAML'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: minio-data
  namespace: minio
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 2Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: minio
  namespace: minio
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: minio
  template:
    metadata:
      labels:
        app: minio
    spec:
      containers:
        - name: minio
          image: quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z
          args: ["server", "/data"]
          ports:
            - containerPort: 9000
          env:
            - name: MINIO_ROOT_USER
              valueFrom:
                secretKeyRef:
                  name: minio-creds
                  key: rootUser
            - name: MINIO_ROOT_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: minio-creds
                  key: rootPassword
          readinessProbe:
            httpGet:
              path: /minio/health/ready
              port: 9000
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: minio-data
---
apiVersion: v1
kind: Service
metadata:
  name: minio
  namespace: minio
spec:
  selector:
    app: minio
  ports:
    - port: 9000
      targetPort: 9000
YAML
kubectl -n minio rollout status deploy/minio
```

Ожидаемо: `deployment "minio" successfully rolled out`.

Теперь бакет `cnpg-backups` (бакет это верхнеуровневая «папка» в S3). Его создаёт клиент `mc` (командная утилита MinIO): временный под выполняет две команды и удаляется. `mc alias set` запоминает адрес и логин под именем `local`, `mc mb` (make bucket) создаёт бакет. Пароль берётся из Secret и передаётся в переменную пода, поэтому в команде его нет. Тег `mc` закреплён так же, как у сервера:

```bash
kubectl -n minio run mc --rm -it --restart=Never \
  --image=quay.io/minio/mc:RELEASE.2025-08-13T08-35-41Z \
  --env="MINIO_PW=$(kubectl -n minio get secret minio-creds -o jsonpath='{.data.rootPassword}' | base64 -d)" \
  --command -- sh -c 'mc alias set local http://minio.minio.svc:9000 minio "$MINIO_PW" && mc mb local/cnpg-backups'
```

Ожидаемо в конце: `Bucket created successfully` с именем `local/cnpg-backups`. Если тега `mc` нет, возьми любой другой со страницы quay.io/minio/mc.

Секрет для CNPG в namespace `notes` нужен отдельный, потому что Secret из одного namespace нельзя использовать в другом. Ключи в нём названы так, как их ждёт CNPG (`ACCESS_KEY_ID`, `ACCESS_SECRET_KEY`). Namespace `notes` уже есть с прошлых уроков:

```bash
kubectl -n notes create secret generic minio-creds \
  --from-literal=ACCESS_KEY_ID=minio \
  --from-literal=ACCESS_SECRET_KEY="$(kubectl -n minio get secret minio-creds -o jsonpath='{.data.rootPassword}' | base64 -d)"
```

5. Закоммить и запушь, дождись Flux. `flux reconcile ... --with-source` просит Flux не ждать интервала, а сразу забрать свежий коммит и применить; `rollout status` ждёт, пока Deployment оператора полностью готов; `grep cnpg.io` оставляет из списка CRD только наши:

```bash
git add -A && git commit -m "cnpg: оператор" && git push
flux reconcile kustomization infrastructure --with-source
kubectl -n cnpg-system rollout status deploy/cnpg-cloudnative-pg
kubectl get crd | grep cnpg.io
```

6. Плагин Barman Cloud (он делает бэкапы, раздел «Бэкапы» выше) ставится отдельным манифестом из релизов проекта `cloudnative-pg/plugin-barman-cloud`. Ему нужен cert-manager из урока 9.4 и оператор в `cnpg-system`, поэтому ставим его последним, когда оператор уже работает. Версию узнаём со страницы релизов (запиши её в раздел «Проверено на версиях»). Разбор: `curl -s` тянет JSON последнего релиза с GitHub, `grep tag_name` оставляет строку с тегом, `cut` вырезает из неё значение между кавычками; `kubectl apply -f` ставит всё, что описано в манифесте релиза:

```bash
V=$(curl -s https://api.github.com/repos/cloudnative-pg/plugin-barman-cloud/releases/latest | grep tag_name | cut -d'"' -f4)
echo "$V"
kubectl apply -f "https://github.com/cloudnative-pg/plugin-barman-cloud/releases/download/${V}/manifest.yaml"
kubectl -n cnpg-system rollout status deploy/barman-cloud
```

Проверка: объект `deployment "barman-cloud" successfully rolled out`, а `kubectl get crd | grep barmancloud` показывает `objectstores.barmancloud.cnpg.io`.

**Что должно получиться:**

```text
deployment "cnpg-cloudnative-pg" successfully rolled out
backups.postgresql.cnpg.io                 2026-09-29T10:12:04Z
clusters.postgresql.cnpg.io                2026-09-29T10:12:04Z
poolers.postgresql.cnpg.io                 2026-09-29T10:12:04Z
scheduledbackups.postgresql.cnpg.io        2026-09-29T10:12:04Z
```

**Как читать вывод:** первая строка говорит, что под оператора запущен и готов. Дальше список CRD: слева имя типа (`clusters.postgresql.cnpg.io` это `Cluster` в группе `postgresql.cnpg.io`), справа время создания. Даты у тебя будут свои. Полный набор CRD может быть больше четырёх (в нём есть и другие типы, например для публикаций и подписок), важно, что четыре главных на месте. CRD видны без указания namespace: это кластерные объекты.

**Объясни себе:**
- Зачем явно указывать политику CRD в `HelmRelease`, если у этого чарта CRD лежат в `templates`?
- Почему оператор в отдельном namespace, а базы в `notes`?

**Типичные ошибки:**
- `no matches for kind "Cluster" in version "postgresql.cnpg.io/v1"`: CRD ещё не установлены, приложение применилось раньше оператора: проверь `dependsOn` из 9.3, оператор в `controllers`, кластер в `apps`.
- `Error: chart "cloudnative-pg" version "0.29.1" not found`: такой версии нет: `helm search repo cnpg/cloudnative-pg --versions` и укажи реальную.
- `pod has unbound immediate PersistentVolumeClaims`: у kind нет свободного PV на MinIO: проверь `kubectl get sc`, должен быть `standard`.

### Задание 2. Cluster с паролем из Vault

**Цель:** описать `Cluster notes-db`, пароль взять из Vault через ESO и увидеть три Service.

**Предскажи:** сколько подов появится при `instances: 2` и чем они отличаются в `kubectl get pods -L cnpg.io/instanceRole`?

<details markdown="1">
<summary>Ответ</summary>

Два: `notes-db-1` с ролью `primary` и `notes-db-2` с ролью `replica`. Также сначала появится короткоживущий Job `notes-db-1-initdb`.

</details>

**Шаги:**

1. Пароль уже лежит в Vault по пути `secret/notes/db` (урок 9.1), поле `password`. Опиши ExternalSecret (объект ESO, который читает значение из Vault и создаёт из него обычный Secret, [урок 9.2](02-vault-k8s-eso.md)), создающий Secret `notes-db-app`. Разбор: `refreshInterval: 1h` значит сверять с Vault раз в час; `secretStoreRef` указывает на хранилище `vault-backend`; в `data` описано, какое поле брать из Vault (`property: password`); в `template` заготовка итогового Secret: тип `kubernetes.io/basic-auth` и два ключа. Выражение с точкой в двойных фигурных скобках подставляет значение `password`.

{% raw %}
```bash
cd ~/notes-gitops
cat > apps/notes/cnpg-secret.yaml <<'YAML'
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: notes-db-app
  namespace: notes
spec:
  refreshInterval: 1h
  secretStoreRef:
    kind: ClusterSecretStore
    name: vault-backend
  target:
    name: notes-db-app
    template:
      type: kubernetes.io/basic-auth
      data:
        username: notes
        password: "{{ .password }}"
  data:
    - secretKey: password
      remoteRef:
        key: notes/db
        property: password
YAML
```
{% endraw %}

2. Опиши хранилище бэкапов и кластер. Сначала `ObjectStore` (раздел «Бэкапы» выше): `retentionPolicy: "7d"` хранить бэкапы 7 дней; `destinationPath` бакет в S3; `endpointURL` адрес MinIO внутри кластера (`minio` это Service, `minio` второй раз namespace); `s3Credentials` откуда брать ключи (имя Secret и ключи в нём); `wal.compression: gzip` сжимать WAL перед отправкой. Потом `Cluster`: `instances: 2` это два инстанса; `imageName` образ PostgreSQL от проекта CNPG (версия закреплена); `storage.size` размер PVC на каждый инстанс; `bootstrap.initdb` создаёт базу `notes` и владельца `notes` с паролем из Secret; `plugins` подключает плагин Barman Cloud, `isWALArchiver: true` значит «этот плагин отправляет WAL», а `barmanObjectName` ссылается на `ObjectStore` по имени:

```bash
cat > apps/notes/cnpg-objectstore.yaml <<'YAML'
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: minio-store
  namespace: notes
spec:
  retentionPolicy: "7d"
  configuration:
    destinationPath: s3://cnpg-backups/
    endpointURL: http://minio.minio.svc:9000
    s3Credentials:
      accessKeyId:
        name: minio-creds
        key: ACCESS_KEY_ID
      secretAccessKey:
        name: minio-creds
        key: ACCESS_SECRET_KEY
    wal:
      compression: gzip
YAML
cat > apps/notes/cnpg-cluster.yaml <<'YAML'
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: notes-db
  namespace: notes
spec:
  # 2 инстанса: primary и реплика (в режиме 8 ГБ поставь 1)
  instances: 2
  imageName: ghcr.io/cloudnative-pg/postgresql:18.6
  storage:
    size: 2Gi
  bootstrap:
    initdb:
      database: notes
      owner: notes
      secret:
        name: notes-db-app
  plugins:
    - name: barman-cloud.cloudnative-pg.io
      isWALArchiver: true
      parameters:
        barmanObjectName: minio-store
YAML
```

3. Добавь все три файла (`cnpg-secret.yaml`, `cnpg-objectstore.yaml`, `cnpg-cluster.yaml`) в `resources` файла `apps/notes/kustomization.yaml`, закоммить, запушь и дождись. `kubectl wait --for=condition=Ready` блокируется, пока у объекта не появится условие «готов» (или не пройдут 300 секунд); `-L cnpg.io/instanceRole` добавляет колонку со значением метки роли; `grep notes-db` оставляет только наши Service:

```bash
git add -A && git commit -m "cnpg: cluster notes-db" && git push
flux reconcile kustomization apps --with-source
kubectl -n notes wait cluster/notes-db --for=condition=Ready --timeout=300s
kubectl -n notes get pods -L cnpg.io/instanceRole
kubectl -n notes get svc | grep notes-db
```

**Что должно получиться:**

```text
cluster.postgresql.cnpg.io/notes-db condition met
NAME         READY   STATUS    RESTARTS   AGE   INSTANCEROLE
notes-db-1   2/2     Running   0          2m    primary
notes-db-2   2/2     Running   0          80s   replica
notes-db-r    ClusterIP   10.96.41.7     <none>   5432/TCP   2m
notes-db-ro   ClusterIP   10.96.12.90    <none>   5432/TCP   2m
notes-db-rw   ClusterIP   10.96.201.33   <none>   5432/TCP   2m
```

**Как читать вывод:** `condition met` значит, что кластер готов. В таблице подов `READY 2/2` это два контейнера: сам `postgres` и сайдкар плагина `plugin-barman-cloud`; в последней колонке роль: `primary` пишет, `replica` копирует. Возраст `80s` у второго пода показывает, что реплика создаётся после primary. Три строки Service это `-r`, `-ro`, `-rw`, у каждого свой ClusterIP (внутренний адрес, у тебя будут другие) и порт 5432, стандартный порт PostgreSQL.

**Объясни себе:**
- Почему пароля нет в git, но кластер его получает?
- Что случится, если ESO ещё не создал `notes-db-app`, а Cluster уже применился? (подсказка: оператор повторяет попытки, пока Secret не появится)

**Типичные ошибки:**
- `secret "notes-db-app" not found`: ExternalSecret не синхронизировался: `kubectl -n notes get externalsecret`, смотри статус и путь в Vault.
- `Error: cannot fetch secret ... permission denied`: политика `notes-read` не покрывает путь: поправь политику Vault из 9.1.
- `unable to create pod: exceeded quota` или `Pending` у `notes-db-2`: на kind не хватает памяти: режим 8 ГБ, `instances: 1`.

> Перед убийством primary попроси нейросеть составить список того, что ты ожидаешь увидеть в `kubectl cnpg status` до и после. Сверь с реальным выводом: расхождение укажет, чего ты не понял.
{: .ai}

### Задание 3. Failover: убей primary

**Цель:** увидеть переключение и замерить, сколько записей приложение не смогло сделать.

**Предскажи:** после `kubectl delete pod notes-db-1` какой под станет primary и сменится ли адрес `notes-db-rw`?

<details markdown="1">
<summary>Ответ</summary>

Primary станет `notes-db-2`. ClusterIP сервиса `notes-db-rw` останется прежним, изменится только endpoint за ним. Удалённый `notes-db-1` вернётся как реплика.

</details>

**Шаги:**

0. Выясни, кто сейчас primary: `kubectl -n notes get pods -L cnpg.io/instanceRole`, в колонке `INSTANCEROLE` ищи `primary`. Дальше в тексте это `notes-db-1`; если у тебя главный `notes-db-2`, подставляй его имя.
1. В первом терминале запусти запись раз в секунду через временный под (пароль берём из Secret). Разбор: `kubectl run writer` запускает под `writer`; `--rm -it --restart=Never` удалит его после выхода и подключит терминал; `--env=PGPASSWORD=...` передаёт пароль клиенту `psql` через переменную окружения, а `$(... | base64 -d)` достаёт пароль из Secret (в Secret всё хранится в base64, `-d` декодирует). `psql -h notes-db-rw -U notes notes -tAc "..."`: `-h` хост, `-U` пользователь, следующее `notes` имя базы, `-t` без заголовков, `-A` без выравнивания, `-c` выполнить запрос. Сам запрос выводит текущее время (`now()::timestamp(0)` округляет его до секунды) и признак `pg_is_in_recovery()` (`t` значит «я реплика», `f` «я primary»). Весь запрос в двойных кавычках, а внешняя команда `bash -c` в одинарных, поэтому внутри запроса нет строковых литералов в одинарных кавычках: они бы закрыли внешние. `2>&1 | head -1` сводит ошибки и вывод в поток и оставляет первую строку, `sleep 1` пауза секунду:

```bash
# --overrides: настройки безопасности, без которых namespace с restricted не примет под
kubectl -n notes run writer --rm -it --restart=Never \
  --image=ghcr.io/cloudnative-pg/postgresql:18.6 \
  --env="PGPASSWORD=$(kubectl -n notes get secret notes-db-app -o jsonpath='{.data.password}' | base64 -d)" \
  --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":26,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"writer","image":"ghcr.io/cloudnative-pg/postgresql:18.6","stdin":true,"tty":true,"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' \
  --override-type=strategic \
  --command -- bash -c 'while true; do psql -h notes-db-rw -U notes notes -tAc "select now()::timestamp(0), pg_is_in_recovery()" 2>&1 | head -1; sleep 1; done'
```

2. Во втором терминале удали primary и смотри роли (`-w` держит команду и печатает изменения; остановить по `Ctrl+C`):

```bash
kubectl -n notes delete pod notes-db-1 --wait=false
kubectl -n notes get pods -L cnpg.io/instanceRole -w
```

**Что должно получиться:** в терминале записи несколько строк ошибок, потом снова успешные ответы. Вывод ниже сокращён: одинаковые строки с ошибкой повторяются, пока нет primary, а я оставил две из них и многоточие.

```text
2026-09-29 10:31:12|f
2026-09-29 10:31:13|f
psql: error: connection to server at "notes-db-rw" (10.96.201.33), port 5432 failed: Connection refused
psql: error: connection to server at "notes-db-rw" (10.96.201.33), port 5432 failed: Connection refused
... (ещё около пяти таких же строк)
2026-09-29 10:31:21|f
```

**Как читать вывод:** строки с временем и `f` это успешные записи на primary. Строки `Connection refused` это секунды, когда за `notes-db-rw` не было ни одного работающего endpoint; при паузе в 1 секунду их набирается примерно по одной на секунду простоя. Потом снова время и `f`: теперь отвечает новый primary. Между 10:31:13 и 10:31:21 прошло 8 секунд: это окно недоступности. Твои числа и количество ошибок будут другими. Когда всё посмотрел, останови цикл в первом терминале по `Ctrl+C`: временный под удалится сам (из-за `--rm`).

Окно недоступности обычно от нескольких секунд до полуминуты. Это твой измеренный RTO для сбоя primary, запиши его в `docs/` для урока 10.3.

**Объясни себе:**
- Почему ошибки были, если реплика уже стояла?
- Что бы произошло, если бы приложение держало пул соединений без переподключения?

**Типичные ошибки:**
- Команда прошла без ошибки, а primary не сменился: ты удалил реплику, и оператор просто пересоздал её под. Определи primary по `kubectl -n notes get pods -L cnpg.io/instanceRole` и удаляй того, у кого `primary`.
- `FATAL: the database system is not yet accepting connections`: соединился с только что поднявшимся инстансом: подожди и проверь `kubectl cnpg status notes-db -n notes`.

> Вставь в нейросеть вывод цикла записи и вывод `kubectl get pods -L cnpg.io/instanceRole -w` и спроси, в какую секунду пропал primary и когда запись вернулась. Сверь ответ с метками времени сам.
{: .ai}

### Задание 4. Бэкап и восстановление в новый Cluster

**Цель:** снять бэкап в MinIO и поднять из него отдельный кластер.

**Предскажи:** можно ли восстановить в кластер с тем же именем `notes-db`, пока старый жив?

<details markdown="1">
<summary>Ответ</summary>

Нет: имена конфликтуют, поды и PVC уже существуют. Восстанавливаем в новый `Cluster` с другим именем, например `notes-db-restore`, проверяем данные и потом решаем, что с ним делать.

</details>

**Шаги:**

1. Сначала положи в базу данные, по которым потом проверишь восстановление. Таблицу `notes` не трогаем: она понадобится в задании 5. Заведём отдельную таблицу `restore_check` с тремя строками. Primary определяем по роли, а не по имени: после задания 3 он мог переехать. `P=$(...)` кладёт имя пода в переменную, `-o name` печатает его в виде `pod/имя`, `${P#pod/}` отрезает приставку:

```bash
P=$(kubectl -n notes get pod -l cnpg.io/cluster=notes-db,cnpg.io/instanceRole=primary -o name)
kubectl -n notes exec ${P#pod/} -c postgres -- psql -U postgres notes -c "create table restore_check as select generate_series(1,3) as n"
```

Ожидаемо: `SELECT 3`.

2. Расписание и ручной бэкап. `method: plugin` и `pluginConfiguration.name` говорят оператору делать копию через плагин Barman Cloud, а в какое хранилище писать, плагин узнаёт из `Cluster` (раздел `plugins`). `backupOwnerReference: self` значит, что созданные по расписанию объекты `Backup` принадлежат самому `ScheduledBackup` и удаляются вместе с ним. `kubectl apply -f - <<'YAML'` применяет манифест, который идёт сразу за командой (а `-f -` значит «читать из стандартного ввода»), `get backup -w` показывает изменения на лету, выход по `Ctrl+C`. Расписание идёт через git, ручной бэкап применяем сразу:

```bash
cat > apps/notes/cnpg-backup.yaml <<'YAML'
apiVersion: postgresql.cnpg.io/v1
kind: ScheduledBackup
metadata:
  name: notes-db-daily
  namespace: notes
spec:
  # формат с секундами: каждый день в 03:00
  schedule: "0 0 3 * * *"
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
  cluster:
    name: notes-db
  backupOwnerReference: self
YAML
# дописываем файл в resources: sed вставляет строку сразу после "resources:"
sed -i.bak '/^resources:/a\
  - cnpg-backup.yaml
' apps/notes/kustomization.yaml
rm apps/notes/kustomization.yaml.bak
# проверка: строка должна найтись, иначе Flux расписание не применит
grep cnpg-backup apps/notes/kustomization.yaml
git add -A && git commit -m "cnpg: расписание бэкапов" && git push
flux reconcile kustomization apps --with-source
kubectl -n notes get scheduledbackup
kubectl -n notes apply -f - <<'YAML'
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: notes-db-manual
  namespace: notes
spec:
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
  cluster:
    name: notes-db
YAML
kubectl -n notes get backup -w
```

3. Когда `PHASE` станет `completed`, создай кластер для проверки (не коммить, это временный эксперимент). Восстановление тоже идёт через плагин: в `externalClusters` кластер-источник описан как `plugin`, где `barmanObjectName` это наш `ObjectStore`, а `serverName` имя кластера, чьи бэкапы лежат в бакете. `bootstrap.recovery.source` указывает на эту запись:

```bash
kubectl -n notes apply -f - <<'YAML'
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: notes-db-restore
  namespace: notes
spec:
  instances: 1
  imageName: ghcr.io/cloudnative-pg/postgresql:18.6
  storage:
    size: 2Gi
  bootstrap:
    recovery:
      source: notes-db
  externalClusters:
    - name: notes-db
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: minio-store
          serverName: notes-db
YAML
kubectl -n notes wait cluster/notes-db-restore --for=condition=Ready --timeout=300s
kubectl -n notes exec notes-db-restore-1 -c postgres -- psql -U postgres notes -tAc "select count(*) from restore_check"
```

4. Убери эксперимент и временную таблицу (она нужна была только для проверки, а в задании 5 не должна мешать):

```bash
kubectl -n notes delete cluster notes-db-restore
kubectl -n notes exec ${P#pod/} -c postgres -- psql -U postgres notes -c "drop table restore_check"
```

**Что должно получиться:**

```text
NAME             AGE   CLUSTER    LAST BACKUP
notes-db-daily   12s   notes-db
NAME              AGE   CLUSTER    METHOD   PHASE       ERROR
notes-db-manual   40s   notes-db   plugin   completed
cluster.postgresql.cnpg.io/notes-db-restore condition met
3
```

**Как читать вывод:** `METHOD plugin` это способ бэкапа (через плагин Barman Cloud), `PHASE completed` значит копия готова и лежит в бакете. `condition met` у второго кластера значит, что он поднялся из бэкапа. Последняя строка это результат `select count(*)` по `restore_check`: 3 строки, те самые, что мы создали до бэкапа. Если пришло 3, данные доехали через бэкап. Ключ `-c postgres` выбирает контейнер: в поде CNPG может быть несколько. Строка `notes-db-daily` в самом начале показывает, что расписание применилось; если там `No resources found`, строка про `cnpg-backup.yaml` не попала в `kustomization.yaml`.

> Вставь в нейросеть вывод `kubectl describe backup notes-db-manual` и спроси, на каком шаге остановилась копия. Сверь ответ с блоком `Events` сам.
{: .ai}

Полноценный учебный restore drill с замером RTO проводится один раз в [уроке 10.3](../10-capstone/03-backup-dr-capacity.md), здесь только механика.

**Объясни себе:**
- Чем `Backup` отличается от `ScheduledBackup`?
- Почему бэкап в MinIO внутри того же kind защищает только от логических ошибок, а не от потери машины?

**Типичные ошибки:**
- `Error: The specified bucket does not exist`: бакет `cnpg-backups` не создан в MinIO: создай его командой `mc mb` из задания 1.
- `PHASE failed ... Access Denied`: неверные ключи в `minio-creds` namespace `notes`: сверь с секретом в `minio`.
- `WAL archiving failed` в `kubectl cnpg status`: неверный `endpointURL` в `cnpg-objectstore.yaml` (нужен `http://`, не `https://`, без TLS в MinIO): исправь адрес.

### Задание 5. Шаг проекта: «Заметки» переезжают на CNPG

**Цель:** перенести данные из StatefulSet `postgres`, переключить приложение на `notes-db-rw` и удалить старое.

**Предскажи:** что произойдёт с приложением, если сначала удалить StatefulSet, а потом делать дамп?

<details markdown="1">
<summary>Ответ</summary>

Дамп сделать будет не из чего, если удалён и PVC (у StatefulSet PVC остаётся, но проще ошибиться). Порядок всегда: остановить запись, дамп, восстановление, проверка, переключение, и только потом удаление старого.

</details>

**Шаги:**

1. Останови запись в старую базу, иначе заметки, добавленные во время дампа, потеряются. `flux suspend kustomization apps` ставит синхронизацию `apps` на паузу. Но Deployment принадлежит релизу, и helm-controller с `driftDetection` вернул бы реплики прямо во время дампа, поэтому релиз ставят на паузу отдельно: `flux suspend helmrelease notes -n notes` ([урок 9.3](03-gitops-flux.md)). После этого `scale --replicas=0` останавливает приложение. Это короткий простой: допустимо на стенде, в проде окно согласуют заранее. Потом дамп из старой БД (`postgres-0` из урока 5.5) и заливка в новую. Разбор: `kubectl exec postgres-0 -- pg_dump ...` запускает `pg_dump` внутри старого пода; `> /tmp/notes-dump.sql` (перенаправление вывода, урок 1.2) сохраняет SQL в файл у тебя на машине; `exec -i ... < файл` подаёт файл на вход `psql` в новом поде. Строка `SET ROLE notes;` перед дампом делает так, что все таблицы создаются от имени `notes`, а не суперпользователя `postgres`: иначе приложение не получит прав на таблицы. Новую базу определяем по роли primary, как в задании 3, а не по имени `notes-db-1`: после failover он мог стать репликой, а в реплику писать нельзя:

```bash
flux suspend kustomization apps
flux suspend helmrelease notes -n notes
kubectl -n notes scale deploy/notes --replicas=0
kubectl -n notes exec postgres-0 -- pg_dump -U notes --no-owner notes > /tmp/notes-dump.sql
P=$(kubectl -n notes get pod -l cnpg.io/cluster=notes-db,cnpg.io/instanceRole=primary -o name)
(echo "SET ROLE notes;"; cat /tmp/notes-dump.sql) | kubectl -n notes exec -i ${P#pod/} -c postgres -- psql -U postgres notes
kubectl -n notes exec ${P#pod/} -c postgres -- psql -U postgres notes -tAc "select count(*) from notes"
```

2. В проекте теперь два разных Secret, и их легко перепутать. `notes-db-app` из задания 2 хранит пароль владельца базы для CNPG (тип `basic-auth`, поля `username` и `password`). Secret `notes-db` из урока 9.2 хранит то, что читает приложение: `DATABASE_URL` и `POSTGRES_PASSWORD`. Меняем второй: хост `db` в нём зашит в шаблоне чарта `helm/notes/templates/externalsecret.yaml`, станет `notes-db-rw.notes.svc`. Пароль в обоих Secret идёт из одного поля Vault `secret/notes/db`, поэтому совпадает.

> **Проходил урок 9.3 до 26 декабря 2026?** Открой `helm/notes/templates/networkpolicy.yaml`. Если там нет портов 53 (DNS) и входа из `monitoring`, сначала замени `ingress` и `egress` блоком из шага 1 задания 3 [урока 9.3](03-gitops-flux.md). Без DNS приложение не найдёт новую базу.

Сетевая политика чарта пускает приложение только к подам старой базы. В `helm/notes/templates/networkpolicy.yaml` добавь в конец списка `egress` (перед строкой {% raw %}`{{- end }}`{% endraw %}) ещё одно правило:

```yaml
    - to:
        - podSelector:
            matchLabels:
              cnpg.io/cluster: notes-db
      ports:
        - {protocol: TCP, port: 5432}
```

Опубликуй чарт версией 0.4.1 (токен тот же classic PAT, что в 9.3) и укажи её в `apps/notes/release.yaml`:

```bash
cd ~/notes
sed -i 's/@db:5432/@notes-db-rw.notes.svc:5432/' helm/notes/templates/externalsecret.yaml   # macOS: sed -i ''
sed -i 's/^version: .*/version: 0.4.1/' helm/notes/Chart.yaml
helm lint helm/notes
export GITHUB_USER="<твой-логин>"
read -rs GHCR_TOKEN && export GHCR_TOKEN
echo "$GHCR_TOKEN" | helm registry login ghcr.io -u "$GITHUB_USER" --password-stdin
helm package helm/notes --destination /tmp
helm push /tmp/notes-0.4.1.tgz "oci://ghcr.io/${GITHUB_USER}/charts"
git add helm/notes && git commit -m "chart 0.4.1: БД на CNPG"
cd ~/notes-gitops
sed -i 's/chart: notes, version: "[^"]*"/chart: notes, version: "0.4.1"/' apps/notes/release.yaml
```

Теперь закоммить gitops-репозиторий и верни синхронизацию. `flux resume` снимает паузу: сначала со слоя `apps`, чтобы в кластер попала новая версия чарта, и только потом с релиза, иначе поды поднялись бы со старым адресом базы. Релиз сам вернёт число реплик из git (мы их обнулили руками), и приложение стартует уже с новым Secret:

```bash
git add -A && git commit -m "notes: БД на CNPG (notes-db-rw)" && git push
flux resume kustomization apps
flux reconcile kustomization apps --with-source
flux resume helmrelease notes -n notes
kubectl -n notes rollout restart deploy/notes
kubectl -n notes rollout status deploy/notes
curl -s --cacert /tmp/notes-ca.crt --resolve notes.lab:443:127.0.0.1 https://notes.lab/notes
```

3. Убедись, что заметки на месте, и только потом удали старое из git (`apps/notes/`: файлы StatefulSet `postgres`, Service `db`, CronJob `pg-backup`, PVC `pg-backups`), закоммить и запушь. Flux с `prune: true` удалит объекты. PVC `data-postgres-0` удали вручную после проверки: `kubectl -n notes delete pvc data-postgres-0`. Если этих файлов в `apps/notes/` нет, ты ставил базу руками. Тогда после проверки заметок удали ровно эти два файла, а не весь каталог: `kubectl delete -f ~/notes/k8s/base/40-postgres.yaml -f ~/notes/k8s/base/60-pg-backup-cronjob.yaml`.
4. Сохрани `/tmp/notes-dump.sql` как последнюю страховку до конца урока, потом удали файл.

**Что должно получиться:**

```text
3
deployment "notes" successfully rolled out
[{"id":1,"text":"первая","created_at":"2026-09-29T09:01:11Z"},{"id":2,"text":"вторая","created_at":"2026-09-29T09:02:03Z"},{"id":3,"text":"третья","created_at":"2026-09-29T09:02:40Z"}]
```

Проверь, что старого нет:

```bash
kubectl -n notes get sts,cronjob
```

```text
No resources found in notes namespace.
```

Состояние проекта: версия 0.7.0, Cluster `notes-db`, Service `notes-db-rw`, бэкапы в MinIO. Долг: MinIO без репликации.

**Как читать вывод:** `3` это число строк в новой базе, оно должно совпасть с тем, что было в старой. Строка `rolled out` подтверждает, что новые поды приложения запущены с новым `DATABASE_URL`. JSON последней строкой это ответ приложения: три заметки на месте. Даты у тебя будут свои. `No resources found` после проверки значит, что StatefulSet и CronJob удалены.

**Объясни себе:**
- Почему `pg_dump` с `--no-owner`?
- Как убедиться, что в новой БД не меньше строк, чем в старой?

**Типичные ошибки:**
- `psql: error: connection to server ... FATAL: password authentication failed for user "notes"`: в Vault и в `notes-db-app` разные пароли, либо в `DATABASE_URL` остался старый: сравни `kubectl get secret` обоих и обнови из Vault.
- `ERROR: permission denied for table notes` в логах приложения после переключения: таблицы созданы от имени `postgres`, потому что залили без `SET ROLE notes;`. Выдай права `ALTER TABLE notes OWNER TO notes;` или повтори заливку в чистую базу.
- `ERROR: role "old_owner" does not exist` при заливке: дамп снят без `--no-owner` и ссылается на роль старой базы, которой в новой нет: сними дамп заново с флагом.
- `pg_dump: error: connection to server on socket ... failed`: пода `postgres-0` нет, StatefulSet уже удалён: восстанови из последнего `pg-backup` (PVC `pg-backups`) или из `/tmp/notes-dump.sql`.

## Сломай и почини

Скрипта поломки для этого урока нет: ты ломаешь сам, руками, через git. Выбери один из трёх сценариев и попроси коллегу (или себя завтрашнего) не подглядывать в разбор ниже.

1. **Запись в реплику.** В шаблоне чарта `helm/notes/templates/externalsecret.yaml` поменяй хост в `DATABASE_URL` с `notes-db-rw` на `notes-db-ro`, опубликуй чарт версией 0.4.2 (команды как в шаге 2 задания 5), укажи её в `apps/notes/release.yaml`, закоммить, запушь, перезапусти Deployment `notes`.
2. **Бэкап падает.** В `apps/notes/cnpg-objectstore.yaml` замени `endpointURL` на `https://minio.minio.svc:9000` (у нашего MinIO нет TLS), закоммить, запушь, создай новый `Backup`.
3. **Primary удалён и не возвращается.** Ломай копию, а не рабочую базу: подними `notes-db-restore` из шага 3 задания 4 (в нём один инстанс), затем `kubectl -n notes delete pod notes-db-restore-1 --wait=false` и `kubectl -n notes delete pvc notes-db-restore-1`. Смотри, что стало с кластером, а в конце убери его: `kubectl -n notes delete cluster notes-db-restore`.

Сценарии 1 и 2 чини через git (Flux откатит ручные правки), не через `kubectl edit`.

### Симптом

Приложение отвечает 500 на `POST /notes`, в логах `cannot execute INSERT in a read-only transaction`, либо `kubectl get backup` показывает `failed`, либо в `kubectl get pods` подов `notes-db` нет или один из них не в `Running`.

### Гипотезы

- Приложение ходит в `notes-db-ro` или в имя реплики, а не в `-rw`.
- Бэкап: неверный endpoint, ключи или нет бакета.
- Primary недоступен: под не стартует, PVC потерян, нет места, отсутствует реплика для повышения.

### Проверки

```bash
kubectl cnpg status notes-db -n notes
kubectl -n notes get cluster notes-db -o wide
kubectl -n notes describe backup "<имя>"
kubectl -n notes logs deploy/notes --tail=20
kubectl -n notes get endpoints notes-db-rw
```

`cnpg status` сводит состояние кластера, репликации и архивации WAL в один экран. `get endpoints notes-db-rw` показывает, есть ли за адресом записи живой primary: пустой список значит, что писать некуда. Подумай, какая проверка сужает поиск быстрее всего.

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

1. Запись в реплику: `DATABASE_URL` указывает на `notes-db-ro` или `notes-db-2`. Проверь `psql -c "select pg_is_in_recovery()"` через этот хост, `t` значит реплика. Исправь хост на `notes-db-rw` в `helm/notes/templates/externalsecret.yaml`, подними версию чарта и в `apps/notes/release.yaml`, закоммить, запушь, перезапусти Deployment.
2. Бэкап `failed`: `kubectl describe backup` и логи пода primary (контейнеры `postgres` и `plugin-barman-cloud`) покажут `Access Denied`, `bucket does not exist` или ошибку соединения. Поправь `endpointURL` в `cnpg-objectstore.yaml` или ключи в `minio-creds`, создай бакет, запусти новый `Backup`. Убедись, что WAL идёт: `kubectl cnpg status` без `Failing` в блоке WAL archiving.
3. Primary удалён и не возвращается: если есть реплика, оператор повысит её сам, дождись; если реплики нет (`instances: 1`, как у копии), нужен restore из бэкапа в новый Cluster (задание 4). Смотри события `kubectl -n notes get events --sort-by=.lastTimestamp`. Профилактика: `instances` не меньше 2 и рабочий бэкап.

</details>

## ИИ в помощь

Нейросеть хорошо объясняет вывод `kubectl cnpg status` и пишет черновики манифестов, но путает поля CNPG между версиями. Общие правила: [ИИ-помощник](../../load-tester/ai.md). Настоящие значения секретов в запрос не вставляй: заменяй их на `CHANGE_ME`.

**Задача:** разобрать состояние кластера.

```text
Вот вывод `kubectl cnpg status notes-db -n notes`:
<вставь вывод>.
Скажи по блокам: кто primary, сколько реплик готово, работает ли архивация WAL и какое отставание. Что в этом выводе настораживает?
```
{: .wrap}

**Проверь ответ:** каждое утверждение найди в самом выводе. Типичная ошибка: нейросеть объявляет кластер здоровым по блоку Cluster Summary и пропускает `Working WAL archiving`.

**Задача:** написать ScheduledBackup.

```text
Напиши `ScheduledBackup` CloudNativePG для кластера `notes-db`, чтобы копия делалась каждый день в 03:00. Объясни каждое поле расписания.
```
{: .wrap}

**Проверь ответ:** расписание должно быть из шести полей, первое секунды: `"0 0 3 * * *"`. Типичная ошибка: расписание из пяти полей, как в обычном cron.

**Задача:** найти причину ошибки подключения.

```text
Приложение пишет: <вставь ошибку>. Строка подключения: postgresql://notes:пароль@notes-db-rw.notes.svc:5432/notes. Укажи, какая из пяти частей адреса виновата, и дай команду проверки.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей из теории: хост, порт, база, пользователь, пароль. Типичная ошибка: совет «перезапусти базу» вместо проверки Secret или имени Service.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Оператор (operator) | Программа в кластере, которая знает, как эксплуатировать конкретную систему, и постоянно приводит её к описанному состоянию |
| CRD | Описание нового типа ресурса, который добавляют в API Kubernetes (`Cluster`, `Backup`) |
| Контроллер, reconcile loop | Программа и её цикл «прочитать желаемое, сравнить с фактическим, исправить разницу» |
| Instance (инстанс) | Один экземпляр базы: под и его диск |
| Primary | Главный инстанс, принимает запись |
| Replica (реплика) | Копия primary только для чтения, получает изменения потоком |
| WAL | Журнал изменений PostgreSQL, по которому реплика догоняет, а бэкап восстанавливается |
| Streaming replication | Реплика получает WAL от primary непрерывным потоком |
| Асинхронная репликация | Primary подтверждает запись, не дожидаясь реплики: быстро, но возможна потеря последних записей |
| Failover / switchover | Аварийное или плановое переключение роли primary на другую реплику |
| RPO / RTO | Допустимая потеря данных и допустимое время простоя ([урок 10.3](../10-capstone/03-backup-dr-capacity.md)) |
| Base backup | Физическая копия файлов базы на момент времени |
| PITR | Восстановление на выбранный момент: базовая копия плюс проигрывание WAL |
| Barman | Инструмент, который CNPG использует для бэкапов и архивации WAL |
| S3, бакет | Стандарт хранения файлов-объектов по HTTP и «корзина» верхнего уровня; MinIO это S3 у нас в кластере |
| `ScheduledBackup` / `Backup` | Бэкап по расписанию / разовый бэкап |
| `bootstrap.initdb` / `recovery` | Создать пустую базу / поднять кластер из бэкапа |
| `notes-db-rw`, `-ro`, `-r` | Service на primary / на реплики / на любой инстанс |
| строка подключения (DSN) | адрес базы одной строкой: пользователь, пароль, хост, порт, имя базы |
| объектное хранилище | хранилище файлов-объектов в бакетах, доступ по HTTP (S3 и совместимые) |
| `endpointURL` | адрес S3-совместимого сервера (у нас MinIO); без него CNPG идёт в AWS |
| `kubectl cnpg status` | сводка по кластеру: главный, реплики, отставание, работа архивации WAL |
| репликация | постоянное копирование изменений главной базы на запасной экземпляр |
| `Cluster` (CNPG) | ресурс: одна база с её копиями, не кластер Kubernetes |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

Кластер Kubernetes для этого урока не запускался. Вывод команд показан как образец формата, у тебя он будет другим: имена, адреса, время и число строк отличаются. Манифесты и версии сверены с документацией проекта, а не прогнаны.

- CloudNativePG: v1.30.1 (не прогонялось)
- PostgreSQL: 18.6 (не прогонялось)
- Flux: v2.9.5
- External Secrets Operator: v2.11.0
- Vault: v2.1.1
- MinIO: тег `RELEASE.2025-09-07T16-13-09Z` (проект больше не развивается, образы не обновляются, статус проверь в репозитории MinIO; только для лаборатории), `mc` с тегом той же поры
- Helm-чарт `cloudnative-pg`: 0.29.1 (appVersion CNPG 1.30.1)
- Плагин Barman Cloud: версия «последний релиз» на момент установки (шаг 6 задания 1), запиши свою; в этом тексте он не прогонялся, имя Deployment `barman-cloud` сверь по `kubectl -n cnpg-system get deploy`
- Встроенный `barmanObjectStore` не используем: он устарел с 1.26, помечен устаревшим, сроки удаления смотри в документации cloudnative-pg.io

## Итог урока: ты умеешь

- [ ] умею объяснить, чем оператор отличается от Helm-чарта
- [ ] умею установить CloudNativePG через `HelmRelease` и увидеть его CRD
- [ ] умею описать `Cluster` с паролем из Vault через ESO
- [ ] умею назвать, какой Service для записи, а какой для чтения
- [ ] умею вызвать failover и замерить окно недоступности
- [ ] умею настроить `ScheduledBackup` в S3-совместимое хранилище и восстановить в новый Cluster
- [ ] умею перенести данные `pg_dump` и `psql` и удалить старый StatefulSet
- [ ] умею диагностировать запись в реплику и упавший бэкап

**Дальше:** [Урок 9.6: прогрессивная доставка](06-progressive-delivery.md)
