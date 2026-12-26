---
layout: lesson
title: "Хранилище и StatefulSet: PostgreSQL в кластере"
topic: 5
lesson: "5.5"
time: "3 ч"
---

## Зачем это нужно

Поды в Kubernetes одноразовые: убил, создался новый, с пустой файловой системой. В [уроке 5.2](02-pods-deployments.md) «Заметки» писали в `emptyDir` (временный каталог, который живёт ровно столько же, сколько под), и данные пропадали вместе с подом. Выглядело это так:

```text
Сохранил заметку:        «купить молоко»
Под перезапустился.
Заметок в списке:        0
```

Для учебных данных это терпимо, для базы данных нет: ей нужен диск, который переживает под, и стабильное имя, чтобы клиенты всегда находили её на месте.

На работе про любой сервис с данными первым делом спрашивают: где живут данные и что с ними будет при удалении пода, StatefulSet и всего namespace. Ошибка здесь стоит потери данных, а не просто рестарта.

Решение такое: данные кладут на отдельный диск, а к поду его подключают по заявке. Заявка называется **PVC** (PersistentVolumeClaim): ты пишешь «нужен 1 ГиБ», а кластер находит или создаёт подходящий диск. Под умер, новый подключается к тому же диску.
Шаг проекта: в `k8s/base/40-postgres.yaml` появляется PostgreSQL с диском на 1 ГиБ, а пароль лежит в Secret, созданном командой, в git он не попадает.

## Что нужно знать

- [Урок 4.3: тома и сети Docker](../04-docker/03-storage-networks.md) - идея тома, который живёт отдельно от контейнера
- [Урок 4.4: SQL и PostgreSQL](../04-docker/04-sql-postgres-basics.md) - `psql`, таблица `notes`
- [Урок 4.5: Compose и PostgreSQL](../04-docker/05-compose-postgres.md) - переменные `POSTGRES_*`, инициализация базы
- [Урок 5.2: Поды и Deployment](02-pods-deployments.md) - почему под одноразовый, `emptyDir`
- [Урок 5.3: Service и DNS кластера](03-services-dns.md) - Service, endpoints (список адресов подов, на которые Service раскидывает запросы), DNS-имена `<svc>.<ns>.svc`

Если что-то из этого забылось, ничего страшного: каждый термин ниже напоминается одной фразой.

## Картина целиком

Файлы внутри контейнера живут, пока жив сам контейнер: как папка `/tmp`, которую система вычищает при перезагрузке. Под в Kubernetes заменяют часто (обновление, сбой узла), поэтому базе нужно хранилище, которое переживает пересоздание пода. Для этого есть несколько объектов:

- **Том** (volume): каталог, который живёт отдельно от пода и подключается в него по нужному пути, как флешка в компьютер. Под умер, том остался.
- **PVC** (заявка на том): объект в namespace, в YAML которого записано «мне нужен 1 ГиБ, чтение и запись с одного узла». Конкретный диск ты не выбираешь, ты описываешь, что нужно.
- **StorageClass** (класс хранилища): правило, как создавать диск по заявке: кто создаёт и что делать с диском после удаления заявки.
- **PV** (постоянный том): сам диск, который создан по заявке и в кластере занят этой заявкой.
- **StatefulSet**: как Deployment, но у подов фиксированные имена (`postgres-0`, `postgres-1`) и у каждого свой закреплённый PVC. Пересозданный `postgres-0` получает тот же диск.
- **Headless Service**: Service без общего адреса, который в DNS отдаёт адреса конкретных подов, поэтому клиент находит именно `postgres-0`, а не любой под.

```mermaid
flowchart TD
    C["клиент: под notes"] -->|"db.notes.svc:5432"| S["Service db (headless)<br>DNS отдаёт адрес пода postgres-0"]
    S --> P["под postgres-0"]
    SS["StatefulSet postgres<br>следит: жив ли postgres-0"] -->|"создаёт и следит"| P
    P -->|"монтирует"| PVC["PVC data-postgres-0"]
    PVC --> PV["PV: кусок диска узла"]
    SC["StorageClass standard<br>создал PV по заявке"] -.-> PV
```

Учти заранее: удаление PVC или всего namespace уничтожает данные без предупреждений. Поэтому большая часть урока про то, что защищает данные, а что нет.

## Теория

### Зачем данным отдельное место

Всё, что программа внутри контейнера записала «просто в файл», лежит в тонком слое записи поверх образа (image), и этот слой удаляется вместе с контейнером. Для приложения без состояния это отлично, а база после пересоздания пода стартует пустой.

Выручает **том** (volume, [урок 4.3](../04-docker/03-storage-networks.md)): каталог, который живёт отдельно от контейнера и подключается (**монтируется**, mount) в него по нужному пути. Программа пишет в обычную папку, а данные ложатся в том. Но тома бывают разные:

| Вид тома | Что это | Пережил ли пересоздание пода |
|---|---|---|
| `emptyDir` | пустой каталог, создаётся вместе с подом | нет, удаляется вместе с подом |
| PVC (persistentVolumeClaim) | каталог или диск, который живёт отдельно от пода | да |

```mermaid
flowchart LR
    subgraph E["emptyDir"]
        direction TB
        E1["1. под создан, каталог создан"] --> E2["2. база пишет данные"] --> E3["3. под удалён, каталог удалён"] --> E4["4. новый под: каталог пустой"]
    end
    subgraph V["PVC"]
        direction TB
        V1["1. PVC создан, том создан"] --> V2["2. под создан, том подключён"] --> V3["3. база пишет данные"] --> V4["4. под удалён, том остался"] --> V5["5. новый под подключает тот же том: данные на месте"]
    end
```

Проверить просто: если `kubectl delete pod` удаляет и данные, это временное место, а не том с сохранением.

> **Главное:** том живёт отдельно от пода; `emptyDir` удаляется вместе с подом, а том на PVC переживает его.
{: .key}

### PV, PVC и StorageClass: как получить диск

Разработчик знает, сколько места нужно приложению, но не знает, какие диски есть в кластере. Администратор знает про диски, но не про нужды приложений. Три объекта разделяют эти заботы.

- **PersistentVolume, PV** (постоянный том): сам диск, например каталог на узле или сетевой диск облака. Это ресурс всего кластера, namespace у него нет.
- **PersistentVolumeClaim, PVC** (заявка на том): «мне нужен 1 ГиБ, чтение и запись с одного узла». Лежит в namespace, под ссылается на неё по имени.
- **StorageClass** (класс хранилища): рецепт, как создавать PV по заявке: кто создаёт диск (provisioner, «поставщик»), что делать с ним после удаления заявки и когда создавать.

Как это происходит по шагам. Когда PVC создан, кластер ищет для него PV:

1. Ты создаёшь PVC и указываешь размер, режим доступа и (необязательно) `storageClassName`. Если имя класса не указано, берётся класс по умолчанию (в kind это `standard`).
2. Контроллер смотрит на класс и просит его поставщика создать том. Так создание тома по требованию называется **динамическим provisioning**.
3. Поставщик создаёт PV, кластер **связывает** (bind) PV и PVC: PVC получает статус `Bound`.
4. Под ссылается на PVC по имени, kubelet (агент на каждом узле, который запускает контейнеры) монтирует том в контейнер.

В kind по умолчанию есть StorageClass `standard` с поставщиком `rancher.io/local-path`: том это обычный каталог на диске того узла, где запущен под. У класса два важных свойства:

- `reclaimPolicy` (политика возврата): что делать с диском, когда заявку удалили. `Delete` удаляет PV вместе с данными, `Retain` оставляет том, и администратор разбирается сам. У `standard` в kind стоит `Delete`, в облаках по умолчанию обычно тоже. Для важных данных заводят класс с `Retain` и делают снапшоты (`VolumeSnapshot`, моментальные копии диска).
- `volumeBindingMode` (когда создавать том). `Immediate` значит сразу при создании PVC, `WaitForFirstConsumer` значит «дождись пода, который будет использовать том». Локальный диск нужен на том же узле, что и под, а узел выбирают только при запуске пода. Поэтому без пода PVC стоит в `Pending`, и это нормально.

Ещё у заявки есть **режим доступа** (accessModes). `ReadWriteOnce` (RWO): том монтируется на запись одним узлом. `ReadWriteMany` (RWX): несколькими сразу (нужно хранилище вроде NFS). База почти всегда работает на RWO.

Локальный диск привязан к узлу: сломался узел, и том недоступен. Поэтому в облаках диски сетевые, их можно отвязать от умершего узла и подключить к другому.

<details markdown="1">
<summary>Для любопытных: зоны доступности и Multi-Attach</summary>

Сетевой диск привязан к зоне доступности (части дата-центра облака), поэтому новый под должен оказаться в той же зоне, иначе он зависнет в `Pending`. Пока кластер не признал узел потерянным (минуты), диск считается занятым, и новый под получит `Multi-Attach error`. Подробности драйверов CSI оставим на потом.

</details>

Вот как это видно в кластере. Полные таблицы `kubectl` шире экрана телефона, поэтому берём нужные столбцы через `-o custom-columns`. Класс хранилища:

```bash
kubectl get sc -o custom-columns=NAME:.metadata.name,PROVISIONER:.provisioner,RECLAIM:.reclaimPolicy,BINDING:.volumeBindingMode
```

```text
NAME       PROVISIONER             RECLAIM   BINDING
standard   rancher.io/local-path   Delete    WaitForFirstConsumer
```

Заявка и том (`-n notes` нужен для PVC, а PV не имеет namespace):

```bash
kubectl -n notes get pvc -o custom-columns=NAME:.metadata.name,STATUS:.status.phase,CLASS:.spec.storageClassName,CAPACITY:.status.capacity.storage
kubectl get pv -o custom-columns=NAME:.metadata.name,STATUS:.status.phase,CLAIM:.spec.claimRef.name,RECLAIM:.spec.persistentVolumeReclaimPolicy
```

```text
NAME              STATUS   CLASS      CAPACITY
data-postgres-0   Bound    standard   1Gi

NAME                                       STATUS   CLAIM             RECLAIM
pvc-8b1a0e0d-42a3-4a7c-b6b1-5a0c3c9e2f41   Bound    data-postgres-0   Delete
```

Имя PV длинное, потому что генерируется из идентификатора заявки. В обычном `kubectl get sc` класс `standard` помечен `(default)`: его получит PVC без `storageClassName`.

`STATUS` у PVC это `Pending` (том ещё не привязан), `Bound` (привязан, под может работать) или `Lost` (том исчез, например PV удалили руками, и данные под угрозой). `Pending` дольше пары минут при уже созданном поде это повод открыть `kubectl describe pvc`. А `CAPACITY` в kind лишь запись в объекте: `local-path` размер не ограничивает. Облачные диски размер соблюдают.

Осторожно: PVC это только заявка, а диск это PV. И удаление пода не удаляет PVC, поэтому данные его и переживают.

> **Прикинь сам:** PVC создан, `get pvc` показывает `Pending`, а пода ещё нет. Это поломка?
{: .predict}

Не обязательно: при `WaitForFirstConsumer` том создают после появления пода. Поломка, если под уже есть, а PVC всё ещё `Pending`.

> **Главное:** PVC это заявка, PV это сам диск, StorageClass это рецепт, как диск создавать; база почти всегда работает на RWO.
{: .key}

### Как читать размеры: `1Gi`, `500Mi`, `1G`

Kubernetes различает два вида приставок. `k`, `M`, `G` десятичные: `1G` это 1 000 000 000 байт. `Ki`, `Mi`, `Gi` двоичные: `1Gi` это 1 073 741 824 байта, примерно на 7% больше. Принято писать двоичные, и в ресурсах пода тоже (`memory: 128Mi` в уроке 5.7). Регистр важен: `1g` Kubernetes не примет.

Размер берут с запасом. Заметки занимают килобайты, но пустая PostgreSQL сама занимает десятки мегабайт (системные таблицы и журнал), и часть тома уходит на служебные файлы.

> **Главное:** `Gi` это степени 1024, `G` это степени 1000; регистр важен, а размер выбирают с запасом на служебные файлы.
{: .key}

### Почему база не Deployment

Deployment ([урок 5.2](02-pods-deployments.md)) создаёт одинаковые взаимозаменяемые поды со случайными именами. Для приложения без состояния это идеально, а для базы плохо по трём причинам.

1. **Общий диск.** В шаблоне Deployment один PVC на все реплики. Две копии PostgreSQL, пишущие в один каталог, портят данные: у каждой свои кэши в памяти, и они не знают друг о друге.
2. **Случайные имена.** Новый под получает новое имя и новый адрес. Клиенту не за что зацепиться, чтобы всегда находить «ту самую» базу.
3. **Порядок обновления.** Deployment при обновлении сначала поднимает новый под, потом убивает старый. На короткое время два процесса работают с одним каталогом: это недопустимо.

Если поставить `replicas: 2` при одном PVC, оба пода на одном узле его смонтируют, и две PostgreSQL начнут писать поверх друг друга. В лучшем случае второй под не стартует, в худшем база испортится, а `kubectl get pods` покажет два здоровых пода. `replicas: 1` спасает только до первого обновления. Стратегия `Recreate` эту проблему убирает, но не даёт ни стабильного имени, ни отдельного диска на реплику.

> **Главное:** для базы Deployment плох тремя вещами: общий диск, случайные имена и порядок обновления «сначала новый».
{: .key}

### StatefulSet: поды с постоянной идентичностью

**StatefulSet** («набор с состоянием») тоже поддерживает нужное число подов, но даёт каждому свою личность:

- **Стабильное имя.** Поды называются `<имя>-0`, `<имя>-1` и так далее: `postgres-0`, `postgres-1`. Число это порядковый номер (ordinal), он не меняется. Если удалить `postgres-0`, новый под снова получит имя `postgres-0`.
- **Свой диск у каждой реплики.** В StatefulSet есть поле `volumeClaimTemplates` («шаблоны заявок на том»). Для каждого пода контроллер создаёт свой PVC по шаблону, имя составляется из имени шаблона и имени пода: `data-postgres-0`. Новый `postgres-0` подключит именно этот PVC.
- **Порядок.** Поды запускаются по очереди: `postgres-1` не стартует, пока `postgres-0` не станет готов. Обновляются в обратном порядке, от большего номера к меньшему.
- **Стабильное сетевое имя** (через headless Service, о нём дальше).

Как это выглядит по шагам при `kubectl delete pod postgres-0`:

```mermaid
flowchart TD
    A["1. Под postgres-0 удалён (Terminating)"] --> B["2. StatefulSet видит: должно быть 1 под, а его нет"]
    B --> C["3. Создаёт под с тем же именем postgres-0"]
    C --> D["4. В шаблоне ссылка на том data: подставляется PVC data-postgres-0, он уже есть"]
    D --> E["5. kubelet монтирует PVC, PostgreSQL находит старый каталог данных и продолжает"]
```

Важное свойство: StatefulSet **не удаляет PVC** ни при своём удалении, ни при уменьшении числа реплик (поле `persistentVolumeClaimRetentionPolicy` по умолчанию `Retain`). Это защита от случайного `delete statefulset`, но неполная:

Что защищает и что нет, удобно держать в таблице:

| Действие | Данные остались? | Почему |
|---|---|---|
| `kubectl delete pod postgres-0` | да | PVC жив, новый под подключит его |
| `kubectl delete statefulset postgres` | да | StatefulSet не удаляет PVC |
| `kubectl delete pvc data-postgres-0` | нет (для `standard`) | политика `Delete` уничтожает PV |
| `kubectl delete namespace notes` | нет | вместе с namespace удаляются все PVC |

Бэкапы и репликацию StatefulSet не делает: он даёт только имя, диск и порядок. Репликацию PostgreSQL и переключение с primary (главный сервер, принимает запись) на replica (копия, только читает) настраивают операторы баз данных, например CloudNativePG ([урок 9.5](../09-secrets-gitops/05-cnpg.md)).

> **Прикинь сам:** ты удалил под `postgres-0`. Какое имя получит новый под и какой PVC подключит?
{: .predict}

Имя `postgres-0` и PVC `data-postgres-0`: StatefulSet возвращает ту же личность и тот же диск. Данные на месте.

Помнишь пропавшую заметку из начала урока? Вот как та же перезагрузка выглядит у базы на StatefulSet:

```text
$ kubectl delete pod postgres-0 -n notes
pod "postgres-0" deleted

$ kubectl get pod,pvc -n notes
NAME             READY   STATUS    RESTARTS   AGE
pod/postgres-0   1/1     Running   0          14s

NAME                                  STATUS   VOLUME      CAPACITY   AGE
persistentvolumeclaim/data-postgres-0 Bound    pvc-a41f…   1Gi        2d
```

Под живёт 14 секунд: его пересоздали с тем же именем. Заявке `data-postgres-0` уже двое суток, значит, данные базы пережили под.

> **Главное:** StatefulSet даёт имя `<имя>-N`, свой PVC на каждую реплику и порядок запуска; PVC при удалении самого StatefulSet не удаляются.
{: .key}

Чтобы клиенты находили конкретный под, StatefulSet работает в паре с особым сервисом.

### Headless Service и стабильное имя

Обычный ClusterIP-сервис ([урок 5.3](03-services-dns.md)) раскидывает запросы по подам, и клиент не знает, кто ответил. Для базы это важно: когда появятся реплики, писать нужно именно в primary. Поэтому StatefulSet берёт **headless Service** (Service «без головы»): в нём `clusterIP: None`, виртуального адреса нет, и DNS отдаёт адреса самих подов.

Как формируются имена:

```text
postgres-0 . db . notes . svc . cluster.local
    |        |     |      |        |
   под    сервис  namespace "это Service"  домен кластера
```

Каждый под получает своё DNS-имя `<под>.<сервис>.<namespace>.svc.cluster.local`. Сервис задаёт поле `serviceName` в StatefulSet (у нас `db`), и оно должно совпадать с именем headless Service.

Пока реплика одна, хватает имени сервиса: `db.notes.svc` (из того же namespace просто `db`). `nslookup db.notes.svc.cluster.local` вернёт что-то вроде `10.244.2.7`, IP пода `postgres-0` из диапазона адресов подов ([урок 5.3](03-services-dns.md)). А у обычного сервиса `notes` адрес виртуальный, вроде `10.96.41.207`.

Осторожно: `serviceName` не создаёт сервис, а только ссылается на него. Без сервиса `db` StatefulSet запустится, но имён у подов в DNS не будет.

> **Главное:** headless Service (`clusterIP: None`) отдаёт адреса подов, а имя пода `<под>.<сервис>.<namespace>.svc.cluster.local`; `serviceName` только ссылается на сервис.
{: .key}

### Пароль базы: Secret и «только при первом запуске»

Образ PostgreSQL настраивают переменными окружения (пары «имя=значение», которые контейнер получает при запуске): `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` ([урок 4.5](../04-docker/05-compose-postgres.md)).

Открытым текстом пароль в манифест не пишут: манифест лежит в git. Для этого есть объект **Secret** (подробно в [уроке 5.6](06-config-secrets.md)): под берёт значение из него полем `secretKeyRef`, а сам Secret мы создаём командой.

Теперь главная ловушка. Образ читает `POSTGRES_PASSWORD` **только при первой инициализации** пустого каталога данных: тогда он создаёт кластер баз программой `initdb` и задаёт пароль. Если каталог уже заполнен, переменные `POSTGRES_*` игнорируются, и пароль остаётся тот, что записан внутри базы.

Разобранный пример:

```text
1. Создан Secret с паролем "aaa", запущена база: initdb записал пароль "aaa" внутрь данных.
2. Ты пересоздал Secret с паролем "bbb" и перезапустил под.
3. Под получил переменную POSTGRES_PASSWORD=bbb, но каталог уже не пуст: переменная не читается.
4. Внутри базы пароль по-прежнему "aaa". Клиент с "bbb" получает: password authentication failed.
```

Это самая частая причина `password authentication failed`, ты поймаешь её в «Сломай и почини». Пароль меняют командой `ALTER USER` внутри базы, а затем обновляют Secret.

> **Главное:** `POSTGRES_PASSWORD` работает один раз, при `initdb` в пустом каталоге; смена Secret пароль в базе не меняет.
{: .key}

### PostgreSQL 18: куда смонтировать том

Образы `postgres` до 17-й версии хранили данные в `/var/lib/postgresql/data`, и том монтировали туда. С 18-й версии данные лежат в подкаталоге с номером версии, `/var/lib/postgresql/18/docker`, чтобы проще обновляться, а объявленный образом том (`VOLUME`) переехал на `/var/lib/postgresql`.

Что из этого следует для манифеста:

- том монтируем в `/var/lib/postgresql` (именно туда, а не в `.../data`), тогда каталог версии окажется внутри тома;
- переменную `PGDATA` (путь к каталогу данных) задавать не нужно.

Что будет при ошибке: если смонтировать том в `/var/lib/postgresql/data`, образ откажется стартовать: в логе будет `Error: in 18+, these Docker images are configured to store database data in a format which is compatible with "pg_ctlcluster"...`, а в конце совет `place a single mount at /var/lib/postgresql`. Контейнер завершится с ошибкой и уйдёт в `CrashLoopBackOff`, том останется пустым. Хорошо, что поломка видна сразу.

Так выглядит каталог внутри контейнера (проверено на `postgres:18`):

```text
/var/lib/postgresql:
18

/var/lib/postgresql/18:
docker
```

Осторожно: инструкции для PostgreSQL 15 и 16 предлагают монтировать `.../data` и задавать `PGDATA`. Для 18 они устарели.

> **Главное:** для PostgreSQL 18 том монтируют в `/var/lib/postgresql`, а `PGDATA` не задают.
{: .key}

### Жизненный цикл тома: от заявки до удаления

По статусам в `kubectl get` видно, что происходит с данными.

| Объект | Статус | Что значит |
|---|---|---|
| PVC | `Pending` | заявка есть, тома ещё нет (ждём первый под или поставщик ещё создаёт диск) |
| PVC | `Bound` | заявка связана с томом, можно использовать |
| PVC | `Terminating` | заявку удалили, но она ещё используется подом: удаление ждёт |
| PV | `Bound` | том отдан заявке |
| PV | `Released` | заявку удалили, но том остался (при `Retain`): данные на месте, но новая заявка сама на него не сядет |
| PV | `Failed` | автоматически вернуть том не получилось, нужен администратор |

Что станет с данными после удаления PVC, решает `reclaimPolicy`:

```mermaid
flowchart LR
    subgraph D["reclaimPolicy: Delete (наш kind)"]
        direction TB
        D1["1. kubectl delete pvc data-postgres-0"] --> D2["2. PV удаляется автоматически"] --> D3["3. поставщик стирает каталог с данными"] --> D4["4. вернуть данные нельзя"]
    end
    subgraph R["reclaimPolicy: Retain (для важных данных, выбирают явно)"]
        direction TB
        R1["1. kubectl delete pvc data-postgres-0"] --> R2["2. PV остаётся в статусе Released"] --> R3["3. данные лежат на диске, никто их не трогает"] --> R4["4. администратор может вручную создать новый PVC и подключить том<br>(после очистки ссылки на старый PVC)"]
    end
```

Пока PVC подключён к работающему поду, `kubectl delete pvc` не удалит его сразу: заявка повиснет в `Terminating` и исчезнет, когда под остановят. Это финализатор, отметка на объекте «не удаляй, пока не выполнено условие».

Осторожно: `Retain` сохраняет только том. Без ручных действий его в работу не вернуть, а при потере самого диска данные пропадут. Политика возврата это не бэкап.

> **Главное:** PVC проходит `Pending`, `Bound`, `Terminating`; PV остаётся `Released` при `Retain`; политика возврата не бэкап.
{: .key}

### Что происходит от `kubectl apply` до данных на диске

Когда что-то не работает, надо понять, на каком шаге порвалась цепочка:

```mermaid
flowchart TD
    A["kubectl apply -f 40-postgres.yaml"] --> B["1. API-сервер сохраняет Service db и StatefulSet postgres"]
    B --> C["2. Контроллер StatefulSet видит: нужен postgres-0, его нет.<br>Создаёт PVC data-postgres-0 (по volumeClaimTemplates) и под postgres-0"]
    C --> D["3. PVC в статусе Pending (WaitForFirstConsumer).<br>Планировщик выбирает узел для пода"]
    D --> E["4. Поставщик local-path создаёт каталог на этом узле и объект PV.<br>PVC становится Bound"]
    E --> F["5. kubelet запускает контейнер postgres:18, монтирует том в /var/lib/postgresql,<br>передаёт POSTGRES_* (пароль из Secret notes-db)"]
    F --> G["6. Скрипт образа видит пустой каталог, запускает initdb,<br>создаёт базу notes и пользователя notes"]
    G --> H["7. Под готов, Service db получает его адрес, DNS db.notes.svc отвечает"]
```

- `Pending` у пода и PVC: застряло на шаге 3 или 4 (нет класса, нет места, не выбран узел).
- `CreateContainerConfigError`: шаг 5, kubelet не нашёл Secret или ключ.
- `password authentication failed` при живом поде: цепочка прошла, но пароль в Secret и в базе разошёлся, потому что шаг 6 выполняется один раз.

> **Главное:** цепочка из семи шагов подсказывает, где ломается: `Pending` значит шаги 3-4, `CreateContainerConfigError` шаг 5, пароль разошёлся из-за шага 6.
{: .key}

### Обновление StatefulSet и что в нём нельзя менять

Когда меняешь шаблон пода (`template`), например версию образа, контроллер обновляет поды по одному от старшего номера к младшему и ждёт готовности каждого. Главный сервер обычно `postgres-0`, поэтому его обновляют последним, после реплик. Имя и PVC под сохраняет.

А поле `volumeClaimTemplates` у существующего StatefulSet менять **нельзя**: API ответит ошибкой. Нужен другой размер или класс, и данных ещё нет? Проще удалить StatefulSet и PVC и начать заново.

<details markdown="1">
<summary>Для любопытных: текст ошибки и обходной путь</summary>

На сервере 1.36 (как в нашем kind) ответ такой: `The StatefulSet "postgres" is invalid: spec: Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template', 'updateStrategy', 'revisionHistoryLimit', 'persistentVolumeClaimRetentionPolicy' and 'minReadySeconds' are forbidden`. В Kubernetes 1.37 текст короче: `spec.volumeClaimTemplates: Invalid value: ...: field is immutable`.

Если данные нужно сохранить, есть путь через удаление только StatefulSet без подов (`kubectl delete statefulset postgres --cascade=orphan`) и повторное создание с новым шаблоном, либо правка самих PVC.

</details>

Увеличить том можно на лету, если у класса стоит `allowVolumeExpansion: true`: правишь `spec.resources.requests.storage` у самого PVC (шаблон действует только на новые). У `standard` в kind расширение выключено, поэтому в облаках заранее берут класс с расширением. Уменьшить том нельзя нигде.

> **Главное:** `volumeClaimTemplates` менять нельзя, размер существующих PVC правят на самих PVC, а уменьшить том нельзя нигде.
{: .key}

Соберём в таблицу, что происходит с данными при типичных сбоях.

### Что случится при сбоях: сводка

Один под и локальный диск, как в kind:

| Ситуация | Что делает Kubernetes | Данные |
|---|---|---|
| Упал процесс `postgres` в контейнере | kubelet перезапускает контейнер в том же поде | целы, том тот же |
| Удалили под | StatefulSet создаёт `postgres-0` заново, подключает тот же PVC | целы |
| Обновили образ | под пересоздаётся с тем же PVC | целы (при совместимых версиях) |
| Удалили StatefulSet | поды удаляются, PVC остаются | целы |
| Удалили PVC | том удаляется (при `Delete`) | потеряны |
| Удалили namespace | удаляется всё внутри, включая PVC | потеряны |
| Умер узел с локальным диском | под не может стартовать на другом узле, том остался на мёртвом | недоступны, пока узел не вернётся |
| Умер узел, диск сетевой | под ждёт, пока кластер поймёт, что узел умер; руками пока не вмешивайся (как это делают осознанно, в этом курсе не разбираем, смотри документацию Kubernetes про node failure для StatefulSet) | целы, простой до решения кластера или оператора |

Строка про образ верна только для совместимых версий. Между большими версиями PostgreSQL (17 на 18) формат данных меняется, и нужна миграция: `pg_upgrade` или дамп и восстановление.

> **Главное:** данные переживают удаление пода, StatefulSet и обновление образа, но не удаление PVC или namespace.
{: .key}

### Когда база в Kubernetes оправдана

Стоит ли вообще держать базу в кластере, зависит от цены ошибки.

- **StatefulSet с одним подом** (как у нас) подходит для учёбы, dev и тестовых стендов: данные не жалко, поднимается за минуту.
- **Оператор БД** (CloudNativePG, Zalando и другие) это программа, которая умеет то, чего не умеет StatefulSet: настраивать реплики, переключать primary при сбое, делать бэкапы по расписанию и восстанавливать на момент времени. Подходит для продовой базы, если команда готова с ним работать.
- **Managed-сервис** (облачная база, например Managed PostgreSQL в Yandex Cloud) снимает всю эксплуатацию с команды: бэкапы, обновления, репликацию делает провайдер.

Бэкап нужен при любом варианте. Простейший это **логический бэкап**: дамп в виде SQL-команд, из которых базу можно воссоздать (`pg_dump`). Ты сделаешь его в практике, а по расписанию в [уроке 5.8](08-jobs-cronjob-daemonset.md). Копия на том же диске и в том же кластере при потере кластера не спасёт. А копия каталога тома у работающей базы может оказаться несогласованной.

> **Главное:** один под StatefulSet подходит для учёбы и dev, для прода берут оператор БД или managed-сервис; бэкап нужен всегда и хранится снаружи.
{: .key}

## Практика

Вывод команд ниже собран по знанию формата, а не из твоего кластера: номера, имена подов и время у тебя будут другими, на это не обращай внимания, важна форма вывода.

Кластер kind `notes` из [урока 5.1](01-why-k8s-cluster.md) должен быть запущен, namespace `notes` создан. Проверь:

```bash
kubectl config current-context
kubectl -n notes get deploy,svc
```

```text
kind-notes
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   3/3     3            3           2d

NAME            TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)    AGE
service/notes   ClusterIP   10.96.41.207   <none>        8080/TCP   2d
```

**Как читать вывод:** `kind-notes` это имя текущего контекста (какой кластер сейчас управляется). Колонка `READY 3/3` у Deployment значит «готово 3 пода из 3 нужных», `AGE` это возраст объекта. У Service `notes` есть `CLUSTER-IP`: обычный виртуальный адрес, в отличие от того, что мы сделаем для базы.

Работать будем из `~/notes` (каталог `k8s/base/` уже есть).

### Задание 1. Secret и StatefulSet с PostgreSQL

Связку манифестов собери по образцу. Проследи три связи: Service находит под по меткам, StatefulSet получает пароль из Secret, а каталог данных подключён к тому из `volumeClaimTemplates`. Самостоятельно проектировать весь набор с пустого файла пока не требуется; опыт с удалением пода должен подтвердить, что ты понимаешь, где сохраняются данные.

**Цель:** запустить PostgreSQL 18 в кластере с постоянным томом и паролем из Secret.

Сначала создай Secret. Разберём команду по частям:

- `kubectl -n notes` значит «в namespace `notes`»;
- `create secret generic notes-db` создаёт Secret типа `generic` (произвольные пары «ключ: значение») с именем `notes-db`;
- `--from-literal=POSTGRES_PASSWORD="..."` задаёт одну пару прямо в команде: ключ `POSTGRES_PASSWORD` и значение;
- `$(openssl rand -hex 24)` это подстановка: shell сначала выполняет команду внутри скобок, а её вывод вставляет в строку. `openssl rand -hex 24` печатает 24 случайных байта в шестнадцатеричном виде: строка из 48 символов `0-9a-f`.

Пароль генерируется и нигде не сохраняется в файлах:

```bash
kubectl -n notes create secret generic notes-db \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
kubectl -n notes get secret notes-db
```

```text
secret/notes-db created
NAME       TYPE     DATA   AGE
notes-db   Opaque   1      1s
```

Используем `-hex`, а не `-base64`: в шестнадцатеричной строке нет символов `/`, `+`, `=`, которые в [уроке 5.6](06-config-secrets.md) пришлось бы экранировать в `DATABASE_URL`.

**Как читать вывод:** `TYPE Opaque` значит «произвольные данные» (обычный Secret), `DATA 1` это число ключей внутри. Значения `get` не показывает.

Теперь манифест. Каждая ключевая строка объяснена комментарием, а после блока идёт разбор.

Создай файл `k8s/base/40-postgres.yaml`:

```yaml
# Headless Service: даёт стабильные DNS-имена подам StatefulSet
apiVersion: v1
kind: Service
metadata:
  name: db
  namespace: notes
  labels:
    app.kubernetes.io/name: postgres
spec:
  clusterIP: None
  selector:
    app.kubernetes.io/name: postgres
  ports:
    - name: postgres
      port: 5432
      targetPort: 5432
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
  namespace: notes
  labels:
    app.kubernetes.io/name: postgres
spec:
  serviceName: db
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: postgres
  template:
    metadata:
      labels:
        app.kubernetes.io/name: postgres
    spec:
      containers:
        - name: postgres
          image: postgres:18
          ports:
            - name: postgres
              containerPort: 5432
          env:
            - name: POSTGRES_DB
              value: notes
            - name: POSTGRES_USER
              value: notes
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: notes-db
                  key: POSTGRES_PASSWORD
          volumeMounts:
            # В postgres:18 данные лежат в /var/lib/postgresql/18/docker, PGDATA не нужен
            - name: data
              mountPath: /var/lib/postgresql
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 1Gi
```

Разбор манифеста:

- Первый документ (до `---`) это headless Service `db`. `clusterIP: None` делает его headless. `selector` говорит, каким подам принадлежат адреса: с меткой `app.kubernetes.io/name: postgres`. `port` и `targetPort` оба 5432: клиенты стучатся в этот порт, он же открыт в контейнере.
- Второй документ это StatefulSet. `serviceName: db` связывает его с сервисом выше (мы разбирали это в теории). `replicas: 1` одна база. `selector.matchLabels` и `template.metadata.labels` должны совпадать: так StatefulSet находит свои поды.
- В `env` три переменных. `POSTGRES_DB` и `POSTGRES_USER` заданы прямо (это не секреты). `POSTGRES_PASSWORD` берётся через `valueFrom.secretKeyRef` из Secret `notes-db`, ключ `POSTGRES_PASSWORD`.
- `volumeMounts` монтирует том с именем `data` в `/var/lib/postgresql` (не в `.../data`, помним про версию 18).
- `volumeClaimTemplates` описывает PVC: имя шаблона `data` (совпадает с именем в `volumeMounts`), режим `ReadWriteOnce`, размер `1Gi` (гибибайт, 1024 в третьей степени байт). `storageClassName` не указан, значит, берётся класс по умолчанию `standard`.

**Предскажи:** как будет называться PVC, который создаст StatefulSet, и в каком статусе он окажется сразу после `apply`, пока под не запущен?

<details markdown="1">
<summary>Ответ</summary>

PVC `data-postgres-0` (шаблон `data` + имя пода), сначала `Pending` (режим `WaitForFirstConsumer`), после запуска пода `Bound`.

</details>

**Шаги:**

1. Проверь и примени. `--dry-run=server` отправляет манифест на проверку в кластер, но ничего не создаёт. `kubectl wait --for=condition=Ready pod/postgres-0 --timeout=180s` ждёт до трёх минут, пока под не станет готов. `-l app.kubernetes.io/name=postgres` показывает только объекты с этой меткой:

```bash
kubectl apply -f k8s/base/40-postgres.yaml --dry-run=server
kubectl apply -f k8s/base/40-postgres.yaml
kubectl -n notes rollout status statefulset/postgres --timeout=180s
kubectl -n notes wait --for=condition=Ready pod/postgres-0 --timeout=180s
kubectl -n notes get statefulset,pod,pvc,svc -l app.kubernetes.io/name=postgres
kubectl -n notes get pvc -o custom-columns=NAME:.metadata.name,STATUS:.status.phase,CAPACITY:.status.capacity.storage,CLASS:.spec.storageClassName
```

2. Убедись, что база отвечает. `kubectl exec postgres-0 -- команда` запускает команду внутри контейнера пода (два дефиса отделяют команду от флагов `kubectl`), `pg_isready` спрашивает у сервера, готов ли он принимать соединения, `logs ... | tail -3` берёт три последних строки журнала:

```bash
kubectl -n notes exec postgres-0 -- pg_isready -U notes -d notes
kubectl -n notes logs postgres-0 --timestamps | tail -3
```

**Что должно получиться** (после `--dry-run=server` вывод `service/db created (server dry run)` и `statefulset.apps/postgres created (server dry run)`, затем `service/db created` и `statefulset.apps/postgres created`; возраст и имя тома у тебя будут другими):

```text
NAME                        READY   AGE
statefulset.apps/postgres   1/1     40s

NAME             READY   STATUS    RESTARTS   AGE
pod/postgres-0   1/1     Running   0          40s

NAME          TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)    AGE
service/db    ClusterIP   None         <none>        5432/TCP   40s

NAME              STATUS   CAPACITY   CLASS
data-postgres-0   Bound    1Gi        standard

/var/run/postgresql:5432 - accepting connections
...
2026-10-26T09:14:07.512345678Z 2026-10-26 09:14:07.512 UTC [1] LOG:  database system is ready to accept connections
```

**Как читать вывод:** `READY 1/1` у StatefulSet и пода значит, что готова единственная реплика (реплика - одна копия пода). `CLUSTER-IP None` подтверждает, что сервис headless. У PVC `STATUS Bound` значит «заявка связана с томом», `CAPACITY` это размер, `CLASS standard` это класс, по которому создан том. Фраза `accepting connections` от `pg_isready` и строка `database system is ready to accept connections` в логе значат, что база запущена.

**Объясни себе:**

- Чем `CLUSTER-IP: None` у сервиса `db` отличается от адреса у сервиса `notes`?
- Откуда взялся PVC, если мы его нигде не описывали отдельным объектом?
- Почему пароль не лежит в YAML и не попадёт в git?

**Типичные ошибки:**

- `Error: secret "notes-db" not found` (статус пода `CreateContainerConfigError`): Secret не создан в namespace `notes`; создай командой выше и подожди, под перезапустится сам.
- `Error: Database is uninitialized and superuser password is not specified`: переменная `POSTGRES_PASSWORD` пуста; проверь ключ в Secret командой `kubectl -n notes get secret notes-db -o jsonpath='{.data}'`.
- `Error: in 18+, these Docker images are configured to store database data in a format which is compatible with "pg_ctlcluster"...` (контейнер завершается, `CrashLoopBackOff`): в томе лежат данные другой версии или том смонтирован не в `/var/lib/postgresql` (например, в `.../data`); возьми новый пустой PVC и смонтируй его ровно в `/var/lib/postgresql`, как в манифесте.
- `initdb: error: directory "/var/lib/postgresql/18/docker" exists but is not empty`: в каталоге версии лежат чужие файлы без `PG_VERSION`, нужен чистый том.

### Задание 2. Подключиться к базе по DNS

**Цель:** проверить, что имена `db.notes.svc` и `postgres-0.db.notes.svc` резолвятся, и создать таблицу `notes` по контракту курса.

**Предскажи:** какой IP вернёт DNS для имени `db.notes.svc`: виртуальный ClusterIP или адрес пода?

<details markdown="1">
<summary>Ответ</summary>

Адрес пода из диапазона podCIDR, например 10.244.2.7. У headless Service виртуального адреса нет, DNS отдаёт адреса endpoints.

</details>

**Шаги:**

1. Резолвинг (превращение имени в адрес) из временного пода. Разбор: `kubectl run dnscheck` создаёт под с именем `dnscheck`; `--rm` удалит его после завершения; `-it` подключает терминал; `--restart=Never` значит «запусти один раз, не перезапускай»; `--image=busybox:1.37` это минимальный образ с набором простых утилит; после `--` идёт команда `nslookup <имя>`, которая спрашивает DNS. Вторая команда делает то же для имени конкретного пода `postgres-0.db.notes.svc.cluster.local`, третья показывает под с колонкой `IP`: у обоих имён должен получиться один адрес, потому что под у нас один. Строка `pod "dnscheck" deleted` значит, что временный под убрался сам:

```bash
kubectl -n notes run dnscheck --rm -it --restart=Never --image=busybox:1.37 -- \
  nslookup db.notes.svc.cluster.local
kubectl -n notes run dnscheck --rm -it --restart=Never --image=busybox:1.37 -- \
  nslookup postgres-0.db.notes.svc.cluster.local
kubectl -n notes get pod postgres-0 -o wide
```

2. Создай таблицу и запиши строку через `psql` внутри пода. `exec -i` передаёт в команду то, что ты пишешь дальше на вход (`-i` без `-t`, потому что терминал здесь не нужен), `<<'SQL' ... SQL` это блок текста, который shell отдаёт команде как ввод (кавычки вокруг `SQL` отключают подстановки), `-U notes -d notes` это пользователь и база. `CREATE TABLE IF NOT EXISTS` создаёт таблицу, только если её нет, `serial` это автоматически растущий номер, `INSERT` добавляет строку, `SELECT` читает. Пароль `psql` не спрашивает, потому что подключается по локальному сокету внутри контейнера (это доверенное соединение):

```bash
kubectl -n notes exec -i postgres-0 -- psql -U notes -d notes <<'SQL'
CREATE TABLE IF NOT EXISTS notes (
  id serial PRIMARY KEY,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notes (text) VALUES ('первая заметка в кластере');
SELECT id, text FROM notes;
SQL
```

**Что должно получиться:**

```text
Server:		10.96.0.10
Address:	10.96.0.10:53

Name:	db.notes.svc.cluster.local
Address: 10.244.2.7

pod "dnscheck" deleted
Server:		10.96.0.10
Address:	10.96.0.10:53

Name:	postgres-0.db.notes.svc.cluster.local
Address: 10.244.2.7

pod "dnscheck" deleted
NAME         READY   STATUS    RESTARTS   AGE   IP           NODE
postgres-0   1/1     Running   0          3m    10.244.2.7   notes-worker2

...
CREATE TABLE
INSERT 0 1
 id |           text
----+---------------------------
  1 | первая заметка в кластере
(1 row)
```

**Как читать вывод:** в `nslookup` строка `Address` это ответ DNS, его нужно сравнить с колонкой `IP` в `get pod -o wide` (`-o wide` добавляет колонки IP и узел). `CREATE TABLE` и `INSERT 0 1` (ноль это служебное поле, один число вставленных строк) сообщают об успехе, таблица в конце это результат `SELECT`. Строка `(1 row)` подтверждает, что найдена одна строка.

**Объясни себе:**

- Совпал ли адрес из DNS с IP пода `postgres-0`? Почему?
- Почему `psql` внутри пода не спросил пароль?
- Что произойдёт с таблицей при удалении пода?

**Типичные ошибки:**

- `psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: No such file or directory`: сервер ещё стартует или упал; смотри `kubectl -n notes logs postgres-0`.
- `psql: error: connection to server ... failed: FATAL:  role "root" does not exist`: забыт ключ `-U notes`: без него `psql` берёт имя пользователя в контейнере (там это `root`), а суперпользователь в нашей базе называется `notes`.
- `nslookup: can't resolve 'db.notes.svc.cluster.local'`: неверный namespace или имя сервиса, проверь `kubectl -n notes get svc db`.

### Задание 3. Удалить под, потом попробовать удалить всё

**Цель:** отличить, что данные защищены (под, StatefulSet), а что нет (PVC, namespace).

**Предскажи:** после `delete pod`, после `delete statefulset` и после `delete pvc` в каких случаях строка про «первую заметку» останется?

<details markdown="1">
<summary>Ответ</summary>

После `delete pod` останется (тот же PVC). После `delete statefulset` тоже (PVC остаётся, при новом `apply` подхватится). После `delete pvc` пропадёт: политика класса `Delete` удаляет PV и каталог.

</details>

**Шаги:**

1. Удали под и проверь данные. `kubectl delete pod` удаляет под, `wait` ждёт, пока StatefulSet создаст новый и он станет готов, `psql -c '...'` выполняет одну SQL-команду:

```bash
kubectl -n notes delete pod postgres-0
kubectl -n notes rollout status statefulset/postgres --timeout=180s
kubectl -n notes wait --for=condition=Ready pod/postgres-0 --timeout=180s
kubectl -n notes exec postgres-0 -- psql -U notes -d notes -c 'SELECT id, text FROM notes;'
```

2. Удали StatefulSet, посмотри на PVC, верни обратно:

```bash
kubectl -n notes delete statefulset postgres
kubectl -n notes get pvc -o custom-columns=NAME:.metadata.name,STATUS:.status.phase,CAPACITY:.status.capacity.storage,CLASS:.spec.storageClassName
kubectl apply -f k8s/base/40-postgres.yaml
kubectl -n notes rollout status statefulset/postgres --timeout=180s
kubectl -n notes wait --for=condition=Ready pod/postgres-0 --timeout=180s
kubectl -n notes exec postgres-0 -- psql -U notes -d notes -c 'SELECT count(*) FROM notes;'
```

3. Сделай логический бэкап на свой компьютер. `pg_dump -U notes -d notes` печатает SQL-команды, которыми можно воссоздать базу, `> notes-backup.sql` (перенаправление) записывает этот вывод в файл на твоей машине, `wc -l` считает строки файла, `grep -c` считает строки с заданным текстом. Бэкапы по расписанию будут в [уроке 5.8](08-jobs-cronjob-daemonset.md):

```bash
kubectl -n notes exec postgres-0 -- pg_dump -U notes -d notes > notes-backup.sql
wc -l notes-backup.sql
grep -c 'первая заметка' notes-backup.sql
```

Файл `notes-backup.sql` оставь: он пригодится в «Сломай и почини», там мы его удалим.

**Что должно получиться:**

```text
pod "postgres-0" deleted
...
 id |           text
----+---------------------------
  1 | первая заметка в кластере
(1 row)

statefulset.apps "postgres" deleted
NAME              STATUS   CAPACITY   CLASS
data-postgres-0   Bound    1Gi        standard
...
 count
-------
     1
(1 row)

97 notes-backup.sql
1
```

**Как читать вывод:** колонки те же, что в задании 1. После удаления StatefulSet PVC остаётся в статусе `Bound`, и его `AGE` больше возраста нового пода: это тот же диск. `count 1` значит «строка на месте». Число строк в дампе у тебя может немного отличаться (97 в проверенном прогоне), важно, что `grep -c` вернул `1`: заметка есть в дампе.

**Объясни себе:**

- Почему PVC пережил удаление StatefulSet и это осознанное решение разработчиков?
- Чем `pg_dump` в файл отличается от копии каталога тома и почему для бэкапа он надёжнее?
- Что теряется, если бэкап лежит в том же кластере и на том же узле, что и база?

**Типичные ошибки:**

- `Error from server (NotFound): pods "postgres-0" not found`: `wait` вызван до того, как контроллер создал под; повтори через пару секунд.
- `pg_dump: error: connection to server on socket ... failed: FATAL:  role "root" does not exist`: не указан `-U notes`, а без него берётся имя пользователя в контейнере (`root`).
- В `notes-backup.sql` первая строка `error: ...`: бэкап пишут в stdout, поэтому не добавляй `-it` (tty портит вывод).

### Задание 4. Шаг проекта: Postgres в `k8s/base/`

**Цель:** зафиксировать состояние проекта: манифест в git, Secret вне git, адрес `db.notes.svc:5432` проверен снаружи пода `notes`.

**Предскажи:** сможет ли под `notes` из Deployment достучаться до `db.notes.svc:5432`, если приложение пока не настроено на Postgres?

<details markdown="1">
<summary>Ответ</summary>

Сеть да (Service работает), но приложение всё ещё в режиме `STORE=file` и базу не использует. Переключение делаем в уроке 5.6 через ConfigMap.

</details>

**Шаги:**

1. Проверь манифест и то, что в репозитории нет пароля. `grep -rn -A1 'name: POSTGRES_PASSWORD' k8s/` ищет строку в файлах каталога рекурсивно (`-r`), печатает номера строк (`-n`) и ещё одну строку после совпадения (`-A1`, After 1). Нам важно, что идёт после имени переменной: `valueFrom` (ссылка на Secret) или `value` (пароль открытым текстом). `git status --short k8s/` показывает состояние файлов в коротком виде:

```bash
cd ~/notes
kubectl apply -f k8s/base/40-postgres.yaml --dry-run=server
grep -rn -A1 'name: POSTGRES_PASSWORD' k8s/
git status --short k8s/
```

2. Проверь доступность порта из пода приложения (у образа `notes` есть `python`). Разбор: `jsonpath='{.items[0].metadata.name}'` достаёт из ответа имя первого пода, `$(...)` подставляет его в переменную `POD`. `python -c "..."` запускает одну строку кода: `socket.create_connection((хост, порт), 3)` пытается открыть TCP-соединение за 3 секунды и падает с ошибкой, если не вышло:

```bash
POD=$(kubectl -n notes get pod -l app.kubernetes.io/name=notes -o jsonpath='{.items[0].metadata.name}')
kubectl -n notes exec "$POD" -- python -c \
  "import socket; s=socket.create_connection(('db.notes.svc', 5432), 3); print('порт 5432 открыт')"
```

3. Зафиксируй:

```bash
git add k8s/base/40-postgres.yaml
git commit -m "k8s: PostgreSQL StatefulSet, headless Service db и PVC 1Gi"
```

**Что должно получиться:**

```text
service/db unchanged (server dry run)
statefulset.apps/postgres unchanged (server dry run)
k8s/base/40-postgres.yaml:47:            - name: POSTGRES_PASSWORD
k8s/base/40-postgres.yaml-48-              valueFrom:
?? k8s/base/40-postgres.yaml
```

Команда `grep` печатает две строки (номера строк у тебя совпадут, если файл набран как в задании 1): после `name: POSTGRES_PASSWORD` идёт `valueFrom:`, а не `value:`, значит, пароля в файле нет. `git status` показывает `?? k8s/base/40-postgres.yaml`, а проверка порта печатает:

```text
порт 5432 открыт
```

Состояние проекта после урока: StatefulSet `postgres`, PVC 1 ГиБ, Service `db`, Secret `notes-db` создан командой. Приложение по-прежнему в режиме `STORE=file`. Манифест лежит в твоём репозитории: `~/notes/k8s/base/40-postgres.yaml`.

**Как читать вывод:** `unchanged (server dry run)` значит, что манифест корректен и совпадает с тем, что уже в кластере. `?? k8s/base/40-postgres.yaml` в `git status` значит, что файл новый и ещё не добавлен в git. Строка `порт 5432 открыт` появляется только при успешном соединении.

**Объясни себе:**

- Почему Secret не в git и что из этого следует для нового кластера (долг: закроется в уроке 9.2)?
- Какой адрес будет в `DATABASE_URL` в следующем уроке?
- Что нужно сделать перед `kind delete cluster`, если данные из базы нужны?

**Типичные ошибки:**

- `error: unable to upgrade connection: container not found ("notes")`: под только что пересоздан и получил другое имя; посмотри его в `kubectl -n notes get pods` и подставь в команду.
- `socket.gaierror: [Errno -2] Name or service not known`: сервис `db` не создан или в другом namespace.
- `fatal: not a git repository`: команда запущена не из `~/notes`.

> Нейросеть уверенно советует «удалить PVC и создать заново». Для базы это потеря данных, поэтому сначала прочитай события пода и PVC и проверь, не `Pending` ли это из-за `WaitForFirstConsumer`.
{: .ai}

## Сломай и почини

В этом разделе ты тренируешь главный навык дежурного: по симптому найти причину. Скрипт сам ломает базу в кластере, не заглядывай в него: диагностика и есть упражнение. Скрипт работает только в namespace `notes` и **стирает данные учебной базы** в сценариях 1 и 2, поэтому запускай его только на своём kind-кластере. Если нужны данные, сделай `pg_dump` из задания 3.

Скачай скрипт. У curl флаг `-f` означает «при ошибке сервера не сохраняй страницу с ошибкой», `-L` разрешает переходить по перенаправлениям, `-o` задаёт имя файла:

```bash
curl -fsSL -o /tmp/break-5.5.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.5/break.sh
echo "022908d23a248811b4f98e887425f9675c4579e4f26f9bf945fe85b10b6cbcf3  /tmp/break-5.5.sh" | shasum -a 256 -c
bash /tmp/break-5.5.sh 1
```

Строка с `shasum` сверяет контрольную сумму скачанного файла: если она не совпала, файл не тот, и запускать его не надо. На работе чужой скрипт сначала читают и только потом запускают. Здесь мы его не читаем лишь потому, что внутри ответ к упражнению; если контрольная сумма поменялась после обновления курса, прочитай скрипт после того, как разберёшь сценарий.

Сценарии: `1`, `2` и `3`. Запуск без `sudo`. Проходи по одному: запусти, найди причину, почини сам или командой `bash /tmp/break-5.5.sh fix`, потом бери следующий. Пока сценарий не исправлен, следующий скрипт не запустит. В конце выполни `fix` и удали скрипт и дамп: `rm /tmp/break-5.5.sh notes-backup.sql`.

### Симптом

- **Сценарий 1.** Под `postgres-0` не запускается, `kubectl get pod` показывает `Pending` уже пять минут.
- **Сценарий 2.** Под `postgres-0` живой и здоровый, но `SELECT` из таблицы `notes` отвечает, что такой таблицы нет: данные пропали. Кто-то «почистил лишнее».
- **Сценарий 3.** Под `postgres-0` в статусе `Running`, но подключение к базе по сети с паролем из Secret заканчивается ошибкой `password authentication failed`.

### Гипотезы

Прежде чем проверять, выпиши хотя бы по две возможные причины для каждого симптома. Для этих симптомов подходят:

1. Для `Pending`: у PVC нет подходящего StorageClass; на узле нет места; PVC привязан к другому узлу.
2. Для пропавших данных: пересоздали PVC; пересоздали namespace; под смотрит на том другого пода.
3. Для ошибки пароля: пароль в Secret не совпадает с паролем внутри базы; неверный ключ в Secret; старый том с другим паролем.

### Проверки

Разбор команд: `describe` показывает подробности объекта, `sed -n '/Events/,$p'` печатает текст от строки со словом `Events` до конца (события внизу это то, что чаще всего объясняет причину), `get sc,pv` показывает классы хранилища и тома, `logs --tail=20` последние 20 строк журнала, `base64 -d` расшифровывает base64 (Secret хранит значения в этом виде), `wc -c` считает символы.

```bash
kubectl -n notes describe pod postgres-0 | sed -n '/Events/,$p'
kubectl -n notes describe pvc data-postgres-0 | sed -n '/Events/,$p'
kubectl get sc,pv
kubectl -n notes logs postgres-0 --tail=20
kubectl -n notes get pvc -o custom-columns=NAME:.metadata.name,STATUS:.status.phase,CAPACITY:.status.capacity.storage,CLASS:.spec.storageClassName
kubectl -n notes get secret notes-db -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d | wc -c
```

Чтобы проверить пароль по сети, запусти временный под с клиентом. `--env` передаёт переменную, `PGPASSWORD` `psql` читает как пароль, `-h db` это адрес сервера по DNS-имени сервиса. Пароль подставляется из Secret командой в `$(...)`:

```bash
kubectl -n notes run pgcheck --rm -it --restart=Never --image=postgres:18 \
  --env PGPASSWORD="$(kubectl -n notes get secret notes-db -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)" \
  -- psql -h db -U notes -d notes -c 'select 1'
```

**Как читать вывод:** в `Events` ищи строки `Warning`: они называют причину. Число из `wc -c` для нашего пароля должно быть 48; если оно другое, Secret пересоздавали. Ошибка `password authentication failed` при ответе сервера значит, что до базы ты дошёл (сеть и DNS в порядке), а не совпал именно пароль.

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**Сценарий 1: PVC `Pending`.** В `describe pvc` событие вида:

```text
Warning  ProvisioningFailed  persistentvolumeclaim/data-postgres-0  storageclass.storage.k8s.io "fast-ssd" not found
```

Причина: в `volumeClaimTemplates` указан несуществующий `storageClassName`. Важно: это поле у StatefulSet менять нельзя, API ответит ошибкой `spec: Forbidden: updates to statefulset spec for fields other than ... are forbidden`. Правильный путь: удалить StatefulSet (данных ещё нет), удалить зависший PVC, поправить манифест и применить заново:

```bash
kubectl -n notes delete statefulset postgres
kubectl -n notes delete pvc data-postgres-0
kubectl apply -f ~/notes/k8s/base/40-postgres.yaml
```

**Сценарий 2: потеря данных.** Таблицы нет, потому что PVC удалили, и StatefulSet создал новый пустой том с новой, пустой базой. Признак: у PVC свежий `AGE`, а у Deployment и Service старый. Вернуть данные из тома нельзя: класс `standard` имеет `reclaimPolicy: Delete`. Остаётся бэкап: `psql < notes-backup.sql`; если дамп ты уже удалил, повтори SQL из задания 2 и создай таблицу заново. Профилактика: бэкапы вне кластера ([урок 5.8](08-jobs-cronjob-daemonset.md)), для продовых классов `Retain`, права на `delete pvc` только у админов, защита namespace. Если есть дамп из задания 3:

```bash
kubectl -n notes exec -i postgres-0 -- psql -U notes -d notes < notes-backup.sql
```

**Сценарий 3: `password authentication failed`.** В ответе клиента:

```text
psql: error: connection to server at "db" (10.244.2.7), port 5432 failed: FATAL:  password authentication failed for user "notes"
```

Причина: Secret `notes-db` изменили, а том хранит базу, инициализированную со старым паролем. Пароль читается только при первом `initdb`. Лечение без потери данных: сменить пароль в базе изнутри пода, где локальное подключение по сокету доверенное:

```bash
NEWPASS=$(kubectl -n notes get secret notes-db -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)
printf "ALTER USER notes PASSWORD '%s';\n" "$NEWPASS" \
  | kubectl -n notes exec -i postgres-0 -- psql -U notes -d notes
```

SQL идёт через stdin (`printf` встроен в shell), а не аргументом `-c`: так пароль не попадёт в список процессов (`ps`) и не задержится в истории команд. В проде пароль меняют через менеджер секретов, а не руками.

Если данных нет и не жалко, можно удалить StatefulSet и PVC: база проинициализируется заново с текущим паролем. В проде так делать нельзя. Заметь: внутри пода `psql` ошибки не показал бы, поэтому поломка видна только клиенту, который ходит по сети, как приложение.

</details>

## ИИ в помощь

Нейросеть хорошо объясняет статусы томов и события, но не видит твои диски, а инструкции из интернета по PostgreSQL часто написаны для версии 15 или 16. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** разобрать, почему под или PVC в `Pending`.

```text
Я учу Kubernetes. Под postgres-0 и PVC data-postgres-0 в статусе <вставь STATUS>.
Вот вывод kubectl describe pvc и блок Events пода: <вставь вывод>.
Скажи, на каком шаге цепочки от apply до данных на диске всё остановилось, и дай три проверки
от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** сверь с цепочкой из семи шагов в теории и с событиями. Типичная ошибка: нейросеть советует «удалить PVC и создать заново», а так теряются данные.

**Задача:** разобраться с `password authentication failed`.

```text
Приложение получает password authentication failed для postgres:18 в Kubernetes.
Я менял Secret <вставь, что менял> и перезапускал под. Объясни, почему так бывает,
и как сменить пароль, не теряя данные.
```
{: .wrap}

**Проверь ответ:** убедись, что ответ про `ALTER USER`, а не про удаление тома: пароль читается только при первом `initdb`. Типичная ошибка: совет «удалить StatefulSet и PVC», который стирает данные.

**Задача:** составить манифест StatefulSet для PostgreSQL 18.

```text
Напиши манифест StatefulSet и headless Service для PostgreSQL 18 в namespace notes: имя postgres,
1 реплика, PVC 1Gi через volumeClaimTemplates, пароль из Secret notes-db. Объясни, куда монтировать том.
```
{: .wrap}

**Проверь ответ:** проверь, что том смонтирован в `/var/lib/postgresql`, а `PGDATA` не задан, и что `serviceName` совпадает с именем сервиса. Типичная ошибка: путь `/var/lib/postgresql/data` из инструкций для старых версий.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Том (volume) | Каталог, который живёт отдельно от контейнера и подключается в него по нужному пути |
| Монтирование (mount) | Подключение тома к каталогу внутри контейнера |
| `emptyDir` | Временный каталог, который создаётся и удаляется вместе с подом |
| PV (PersistentVolume) | Конкретный кусок хранилища в кластере, без namespace |
| PVC (PersistentVolumeClaim) | Заявка на том: размер и режим доступа, живёт в namespace |
| StorageClass | Рецепт, как создавать тома по заявкам: поставщик, политика удаления, режим привязки |
| Provisioner | Программа, которая по заявке создаёт том (в kind `rancher.io/local-path`) |
| `reclaimPolicy` | Что делать с томом после удаления заявки: `Delete` (удалить с данными) или `Retain` (оставить) |
| `WaitForFirstConsumer` | Создавать том только когда появится под, который его использует |
| accessModes, RWO | Режимы доступа: `ReadWriteOnce` одним узлом на запись, `ReadWriteMany` несколькими |
| CSI | Единый интерфейс, через который кластер подключает хранилища разных производителей |
| StatefulSet | Контроллер подов со стабильными именами, своим диском у каждого и порядком запуска |
| `volumeClaimTemplates` | Шаблон, по которому StatefulSet создаёт отдельный PVC каждому поду |
| Headless Service | Service с `clusterIP: None`: без виртуального адреса, DNS отдаёт адреса подов |
| Ordinal | Порядковый номер пода в StatefulSet: `postgres-0`, `postgres-1` |
| Secret | Объект для паролей и токенов, значения хранятся в base64 (подробно в уроке 5.6) |
| `initdb` | Создание нового кластера баз PostgreSQL в пустом каталоге, только тогда читается `POSTGRES_PASSWORD` |
| `PGDATA` | Путь к каталогу данных PostgreSQL; в образе 18 задавать не нужно |
| `pg_dump` | Программа, которая печатает SQL-команды для воссоздания базы (логический бэкап) |
| Crash recovery | Восстановление PostgreSQL по журналу после аварийной остановки |
| Оператор БД | Программа в кластере, которая умеет реплики, переключение и бэкапы базы |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

Проверено командами на этом курсе (Docker на Mac, без кластера Kubernetes):

- PostgreSQL 18 (образ `postgres:18`): каталог данных `/var/lib/postgresql/18/docker`, `pg_isready`, создание таблицы и вставка строки через `psql` с `<<'SQL'`, `pg_dump` (97 строк дампа для одной строки), `password authentication failed` при неверном пароле по сети, `role "root" does not exist` при забытом `-U`, `relation ... does not exist` для отсутствующей таблицы;
- манифест `40-postgres.yaml`: `kubeconform -strict` без замечаний (схема Kubernetes 1.3x); скрипт `break/5.5/break.sh`: `shellcheck` без замечаний, логика проверена чтением.

Не прогонялось в кластере kind, вывод команд `kubectl` взят из предыдущей редакции урока и сверен по знанию формата (значения `AGE`, имя PV и IP пода у тебя будут другими):

- kind: v0.33.0, Kubernetes: 1.36.4 (образ `kindest/node:v1.36.4` с дайджестом из релиза kind v0.33.0), kubectl: 1.37.1, StorageClass `standard` (rancher.io/local-path);
- busybox: 1.37.

## Итог урока: ты умеешь

- [ ] объяснить, чем PV, PVC и StorageClass отличаются и что значит `WaitForFirstConsumer`
- [ ] собрать StatefulSet с `volumeClaimTemplates` и headless Service по образцу и объяснить связь пода, имени и постоянного тома
- [ ] создать Secret командой и подключить его пароль в контейнер PostgreSQL 18
- [ ] проверить, что данные пережили удаление пода и StatefulSet, и назвать, что их убивает
- [ ] сделать `pg_dump` из пода и восстановить из дампа
- [ ] диагностировать `Pending` у PVC и `password authentication failed` по событиям и логам
- [ ] решить, когда БД в кластере оправдана, а когда нужен оператор или Managed-сервис

**Дальше:** [Урок 5.6: ConfigMap и Secret](06-config-secrets.md)
