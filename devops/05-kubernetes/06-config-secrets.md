---
layout: lesson
title: "ConfigMap и Secret"
topic: 5
lesson: "5.6"
time: "3 ч"
---

## Зачем это нужно

Образ (готовый к запуску «слепок» приложения, [урок 4.2](../04-docker/02-dockerfile.md)) `notes:0.4.0` один, а окружений несколько: локально, в dev (тестовая среда разработчиков), в проде (боевая среда, где работают настоящие пользователи). Отличаются адрес базы данных, уровень логов (как подробно приложение пишет о своей работе), пароль. Вот как это выглядит:

```text
Образ у всех окружений один:  notes:0.4.0

                     Локально      Dev            Прод
Адрес базы:          localhost     db.dev         db.prod
Пароль:              123           dev-secret     (длинный, секретный)
```

Приложение одно, а настройки у каждого окружения свои. Если зашить это в образ, придётся собирать новый образ на каждое изменение, а пароль окажется в реестре образов (общем складе образов, откуда кластер их скачивает: например, `ghcr.io`), откуда его может скачать любой с доступом. Kubernetes отделяет настройки от образа: обычные лежат в ConfigMap, чувствительные (пароли, токены) в Secret.

На работе с этим сталкиваются каждый день: под не стартует из-за пропавшего ключа, конфиг поменяли, а приложение работает по-старому, пароль случайно попал в git. Отдельная ловушка: Secret выглядит зашифрованным, но это всего лишь base64. Base64 - способ записать любые данные обычными буквами и цифрами (так «пароль» превращается в `0L/QsNGA0L7Qu9GM`); прочитать может любой без ключа, секретности в этом нет. Подробно разберём ниже.

Шаг проекта: «Заметки» переходят с файла на PostgreSQL (`STORE=postgres`); обычные настройки берутся из ConfigMap `notes-config`, строка подключения `DATABASE_URL` из Secret `notes-db`. **ConfigMap** - объект кластера, в котором лежат обычные настройки в виде пар «ключ: значение». **Secret** - такой же объект, но для паролей и токенов. **Строка подключения** - одна строка с адресом базы, именем пользователя и паролем, например `postgresql://notes:пароль@db:5432/notes`: по ней приложение находит базу и входит в неё.

## Что нужно знать

- [Урок 5.2: поды и Deployment](02-pods-deployments.md) - мы правим `10-deployment.yaml`, поэтому нужно понимать шаблон пода и `rollout` (выкатку: замену старых подов новыми при изменении Deployment)
- [Урок 5.3: Service и DNS кластера](03-services-dns.md) - адрес БД `db` это DNS-имя Service внутри namespace
- [Урок 5.5: хранилище и StatefulSet](05-storage-statefulset-postgres.md) - PostgreSQL уже работает в кластере, Secret `notes-db` с паролем уже создан
- [Урок 4.5: Compose и PostgreSQL](../04-docker/05-compose-postgres.md) - там пароль жил в `.env`, теперь его место занимает Secret
- [Урок 4.2: Dockerfile](../04-docker/02-dockerfile.md) - переменные окружения приложения (пары «имя=значение», которые операционная система передаёт запущенной программе, например `LOG_LEVEL=info`) и почему образ не должен содержать конфигурацию (конфигурация - настройки, от которых зависит поведение программы, но которые не являются её кодом)

## Картина целиком

Представь, что образ приложения это типовой бланк заявления, напечатанный тысячей экземпляров. Бланк одинаковый для всех, но в каждом отделении в него вписывают своё: адрес отделения, язык, город. Бланк не перепечатывают ради этого. Такое «вписываемое» и есть конфигурация.

- **ConfigMap** это лист с обычными реквизитами: адрес, уровень подробности логов, имя хранилища. Читать его может любой сотрудник отделения. Так и задумано.
- **Secret** это запечатанный конверт с паролем. Но конверт из прозрачной плёнки: кто получил доступ к конверту, видит содержимое. Защита не в непрозрачности, а в том, кому вообще разрешено брать конверт.
- **Под** это сотрудник, которому перед сменой выдают бланк, лист и конверт.
- **Kubelet** (агент на узле, который запускает контейнеры) это тот, кто раскладывает выданное по местам перед началом смены.

```mermaid
flowchart TD
    CM["ConfigMap notes-config<br>STORE=postgres, HOST=0.0.0.0,<br>PORT=8080, LOG_LEVEL=info"] -->|"envFrom (все ключи)"| K["kubelet собирает окружение"]
    SE["Secret notes-db<br>POSTGRES_PASSWORD=..., DATABASE_URL=postgresql://notes:...@db:5432/notes"] -->|"secretKeyRef (один ключ)"| K
    K --> P["под notes: переменные STORE, HOST, PORT, LOG_LEVEL, DATABASE_URL"]
    P --> A["app.py читает их через os.environ"]
```

Аналогия ломается на обновлении: если лист в отделении заменили, сотрудник, уже начавший смену, продолжает работать по старой копии. В Kubernetes так же: переменные окружения читаются один раз при старте, поэтому после правки ConfigMap поды нужно перезапустить.

## Теория

### Зачем отделять настройки от образа

Образ собирают один раз, кладут в реестр (registry, склад образов вроде `ghcr.io`), и тот же образ идёт по цепочке dev, test, prod без пересборки. Тогда тестируется именно то, что поедет в прод.

Но между окружениями различаются вещи:

| Настройка | dev | prod |
|---|---|---|
| адрес базы данных | `db-dev.internal:5432` | `db-prod.internal:5432` |
| уровень логов | `debug` | `info` |
| пароль базы | `dev-password` | длинная случайная строка |

Если вписать это в образ, на каждое изменение его придётся пересобирать, и образы dev и prod перестанут быть одним и тем же. А пароль окажется внутри образа, в реестре и в кэшах узлов. Из слоёв он не стирается, даже если в следующей сборке файл удалили.

Поэтому образ не знает, где он запущен, а настройки получает снаружи при запуске (это правило из методологии Twelve-Factor App). Ты уже делал так: `docker run -e STORE=postgres ...` и `.env` в Compose ([урок 4.5](../04-docker/05-compose-postgres.md)). Kubernetes хранит такие настройки в своих объектах, ConfigMap и Secret.

> **Прикинь сам:** образ с зашитым паролем лежит в реестре. В следующей сборке ты удалил файл с паролем. Безопасно ли это?
{: .predict}

Нет: пароль остался в слоях старого образа, а старые образы лежат в реестре и в кэшах узлов. Пароль нужно считать раскрытым и сменить.

> **Главное:** образ собирают один раз и передают ему настройки снаружи; пароль в образе или коде это утечка.
{: .key}

### Переменные окружения: как приложение получает настройки

**Переменная окружения** (environment variable) это пара «имя = значение», которую операционная система передаёт запущенной программе. В `LOG_LEVEL=debug python3 app.py` программа узнаёт, что `LOG_LEVEL` равна `debug`. Так в [уроке 1.8](../01-linux/08-systemd-editors.md) файл `/etc/notes/notes.env` передавал настройки «Заметкам».

Читает их `app.py` версии v4 ([урок 4.4](../04-docker/04-sql-postgres-basics.md)) так:

```python
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8080"))
LOG_LEVEL = os.environ.get("LOG_LEVEL", "info").upper()
STORE = os.environ.get("STORE", "file")
DATABASE_URL = os.environ.get("DATABASE_URL", "")
```

Второй аргумент `get` это значение по умолчанию, если переменной нет.

Тут есть два свойства, на которых всё дальше держится. Первое: **значение всегда строка**. Даже `PORT=8080` для программы это текст `"8080"`, поэтому код делает `int(...)`. Второе: окружение **фиксируется в момент запуска**. Программа получает копию переменных, и если исходное значение потом поменяли, она этого не увидит до перезапуска.

> **Прикинь сам:** программа запущена с `LOG_LEVEL=info`, а в другом терминале ты выполнил `export LOG_LEVEL=debug`. Что пишет программа?
{: .predict}

По-прежнему `info`: окружение скопировано при запуске. Нужен перезапуск.

> **Главное:** переменная окружения это всегда строка, и окружение фиксируется в момент запуска процесса.
{: .key}

### ConfigMap: настройки отдельно от образа

**ConfigMap** («карта конфигурации») это объект с парами «ключ: значение». Он лежит в namespace, и любой под этого namespace может его подключить. Размер до 1 МиБ: он для настроек, а не для данных.

Так выглядит ConfigMap для «Заметок»:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: notes-config
  namespace: notes
data:
  STORE: postgres
  HOST: 0.0.0.0
  PORT: "8080"
  LOG_LEVEL: info
```

`metadata.name` это имя, по которому на объект ссылаются поды, а пары лежат в `data`. `PORT: "8080"` в кавычках не случайно: без них YAML прочитает число, а ConfigMap принимает только строки, и кластер отклонит манифест с ошибкой вида `cannot unmarshal number into Go struct field ConfigMap.data of type string`.

Подключить ConfigMap к поду можно тремя способами:

1. **Все ключи как переменные окружения:** `envFrom` с `configMapRef`. Каждый ключ становится переменной с тем же именем.
2. **Один ключ как одна переменная:** `env` с `valueFrom.configMapKeyRef`. Можно задать другое имя переменной.
3. **Как файлы:** ConfigMap монтируется томом, каждый ключ становится файлом, а значение его содержимым.

Переменные проще всего, их приложение и читает. Файлы удобны, когда программа ждёт конфиг целиком, например `nginx.conf`: весь текст кладут одним ключом.

```mermaid
flowchart LR
    subgraph C["ConfigMap demo-config"]
        K1["LOG_LEVEL: info"]
        K2["GREETING: hello"]
    end
    subgraph D["Каталог /etc/demo в контейнере (том)"]
        F1["/etc/demo/LOG_LEVEL<br>содержимое: info"]
        F2["/etc/demo/GREETING<br>содержимое: hello"]
    end
    K1 --> F1
    K2 --> F2
```

Сам ConfigMap ничего не делает, пока под на него не сослался.

> **Главное:** ConfigMap хранит пары строк до 1 МиБ; подключают его переменными (`envFrom`, `configMapKeyRef`) или файлами через том.
{: .key}

### Как ConfigMap попадает в контейнер: переменные и файлы

От способа подключения зависит, что будет при изменении ConfigMap.

**Переменные окружения.** Перед запуском контейнера kubelet читает значения из ConfigMap и передаёт их контейнеру. Дальше окружение зафиксировано, и о правках контейнер не узнает.

**Файлы.** Kubelet создаёт том с содержимым ConfigMap и периодически сверяет его, поэтому файлы в контейнере меняются сами, обычно за минуту-полторы. Но программа должна ещё перечитать файл: большинство читают конфиг один раз при старте.

Сводка:

| Способ | Обновится ли в работающем поде | Что нужно для применения |
|---|---|---|
| `envFrom`, `env` | нет, окружение зафиксировано | перезапустить поды: `kubectl rollout restart` |
| файл из тома | да, через минуту-две | чтобы программа перечитала файл; иногда тоже рестарт |
| файл через `subPath` | нет, никогда | перезапуск подов |

`subPath` монтирует не весь каталог, а один файл из ConfigMap в нужное место. Это удобно, когда нельзя перекрывать каталог, но автообновления у такого файла нет.

Пусть `LOG_LEVEL` подключён и переменной, и файлом, а ты поменял `info` на `debug`. Через минуту-две `$LOG_LEVEL` в поде всё ещё `info`, а в файле `/etc/demo/LOG_LEVEL` уже `debug`. Именно это ты увидишь в практике, и это не поломка.

> **Главное:** переменные из ConfigMap не обновляются в работающем поде, файлы из тома обновляются через минуту-две, файл через `subPath` не обновляется никогда.
{: .key}

### Как работает обновление файлов из ConfigMap

Почему так? Kubelet не кладёт файлы прямо в каталог монтирования. Он создаёт внутри служебную папку с отметкой времени, а в каталоге оставляет **символические ссылки** (symlink, «ярлык», файл, который указывает на другой файл):

```text
/etc/demo/
  ..data -> ..2026_09_30_10_00_00.123456789    (ярлык на текущую папку с файлами)
  ..2026_09_30_10_00_00.123456789/
      LOG_LEVEL                                  (настоящий файл)
      GREETING
  LOG_LEVEL -> ..data/LOG_LEVEL                  (ярлык, через который ты читаешь)
  GREETING  -> ..data/GREETING
```

Когда ConfigMap меняется, kubelet делает новую папку со свежими файлами и одним действием переключает на неё ярлык `..data`. Поэтому программа никогда не увидит половину старого конфига и половину нового. А при `subPath` в контейнер смонтирован конкретный старый файл, и переключение ярлыка его не касается.

Точного срока обновления нет: kubelet сверяет тома примерно раз в минуту и ещё кэширует содержимое. Нужен точный момент применения, делай рестарт.

> **Главное:** kubelet обновляет том одним переключением ярлыка `..data`, поэтому программа не увидит половину старого и половину нового конфига.
{: .key}

### Secret: тот же ConfigMap, но для секретов

Для паролей и токенов есть **Secret**. Устроен он так же (пары «ключ: значение», переменные или файлы), но защищён скромнее, чем принято думать.

Значения в поле `data` записаны в **base64**: так любые байты (переводы строк, бинарные ключи) превращаются в обычные буквы, цифры, `+`, `/` и `=`. Это **кодирование** (encoding), обратимое без ключа, а не шифрование (encryption), где без ключа не расшифровать.

<details markdown="1">
<summary>Как работает base64 на пальцах (для любопытных)</summary>

Байты текста режутся на группы по три (24 бита), каждая группа на четыре куска по 6 бит, и каждое число от 0 до 63 заменяется знаком из таблицы `A-Z a-z 0-9 + /`. Вот `CHANGE_ME`, которое ты используешь в практике:

```text
текст:      C H A     N G E     _ M E
в байтах:   67 72 65  78 71 69  95 77 69
в base64:   Q0hB      TkdF      X01F
результат:  Q0hBTkdFX01F
```

Девять символов текста дают ровно три группы по три байта, поэтому запись получилась без `=` на конце. Если байтов не кратно трём, добавляются знаки `=` для выравнивания. Расшифровать `Q0hBTkdFX01F` может любой одной командой `base64 -d`, ключ не нужен. Поэтому запись `cGFzc3dvcmQ=` в чате это не «зашифрованный пароль», а слово `password`.

</details>

Что Secret даёт по сравнению с ConfigMap:

- **Отдельные права.** Правилами RBAC ([урок 5.12](12-k8s-security.md)) можно разрешить читать ConfigMap и запретить читать Secret.
- `kubectl describe secret` не печатает значения, только размеры.
- Kubelet держит Secret на узле в tmpfs (в оперативной памяти), а не на диске.

А вот чего не даёт. В etcd (базе, где кластер хранит своё состояние) Secret по умолчанию лежит без шифрования. Кто может сделать `get` на Secret, получает значение: base64 декодируется за секунду. Шифрование etcd (encryption at rest) включают администраторы, в managed-кластерах облаков оно обычно уже включено.

В манифесте можно писать значение обычным текстом в поле `stringData`, кластер сам переложит его в `data`.

Отсюда главное правило: манифест с настоящим паролем в git не кладут, даже в base64. В этом уроке Secret создаётся командой, и это долг проекта до [урока 9.2](../09-secrets-gitops/02-vault-k8s-eso.md), где секреты придут из специального хранилища.

> **Прикинь сам:** коллега прислал в чат `cGFzc3dvcmQ=` и говорит, что это надёжно зашифровано. Что ответишь?
{: .predict}

Это base64: `echo cGFzc3dvcmQ= | base64 -d` даёт `password`. Ключ не нужен, значит, это кодирование.

> **Главное:** base64 это обратимое кодирование без ключа; в etcd Secret по умолчанию без шифрования, а защищают его права доступа.
{: .key}

### Типы Secret

Поле `type` подсказывает, что лежит внутри, и для некоторых типов включает проверку формата. Основные:

У Secret есть поле `type`. Оно подсказывает Kubernetes и другим программам, что лежит внутри, и включает проверку формата. Основные типы:

| Тип | Что внутри | Для чего |
|---|---|---|
| `Opaque` | любые пары «ключ: значение» | по умолчанию, пароли и токены; наш `notes-db` |
| `kubernetes.io/tls` | ключи `tls.crt` и `tls.key` | сертификат и приватный ключ для HTTPS (Ingress и Gateway) |
| `kubernetes.io/dockerconfigjson` | файл `.dockerconfigjson` | логин и пароль к реестру образов, чтобы узел мог скачать закрытый образ |
| `kubernetes.io/basic-auth` | ключи `username` и `password` | пара логин и пароль |

`Opaque` значит «непрозрачный»: структуру Kubernetes не проверяет. У остальных проверяет, например `kubernetes.io/tls` без ключа `tls.key` API отклонит. Тип `dockerconfigjson` ты встретишь с приватными реестрами: под ссылается на такой Secret полем `imagePullSecrets`, а без него будет `ImagePullBackOff` с `unauthorized`. На безопасность тип не влияет.

> **Главное:** `Opaque` по умолчанию, остальные типы проверяют формат; тип не влияет на безопасность.
{: .key}

### Как безопасно обращаться с Secret

Защита Secret держится на том, кто может его прочитать, поэтому круг лиц не расширяют без нужды.

1. **Минимум прав.** Учти обход: кто может создавать поды в namespace, может подключить к своему поду нужный Secret и вывести значение в лог. Так что это право близко к праву читать все секреты namespace.
2. **Минимум ключей** (принцип наименьших привилегий, least privilege). `envFrom` с `secretRef` отдаёт все ключи, а `env` с `secretKeyRef` только названный. «Заметкам» нужен лишь `DATABASE_URL`, поэтому `POSTGRES_PASSWORD` в их поде не появится.
3. **Файлы вместо переменных, когда можно.** Переменные видны в `printenv`, могут попасть в отчёт об аварии и наследуются дочерними процессами. Нам для простоты хватает переменной.
4. **Не печатать в логи и чаты.** Значение, один раз попавшее в лог или репозиторий, считается раскрытым, его меняют.
5. **Вне git.** Секреты держат во внешних хранилищах вроде Vault ([урок 9.2](../09-secrets-gitops/02-vault-k8s-eso.md)).

> **Главное:** минимум прав, минимум ключей, не печатать в логи и не класть в git; право создавать поды близко к праву читать секреты namespace.
{: .key}

### Как настройки доходят до контейнера и что бывает при ошибке

Перед запуском контейнера kubelet собирает окружение по ссылкам из манифеста. Если хоть одна ведёт в пустоту (нет ConfigMap, Secret или ключа в нём), контейнер не создаётся, а под получает статус `CreateContainerConfigError`.

Его легко перепутать с другими:

| Статус | На каком шаге сломалось | Где искать причину |
|---|---|---|
| `ImagePullBackOff` | не удалось скачать образ | `describe pod`, события |
| `CreateContainerConfigError` | не собралась конфигурация: нет ConfigMap, Secret или ключа | `describe pod`, события; логов нет |
| `CrashLoopBackOff` | контейнер запустился, но процесс завершился с ошибкой | `logs`, `logs --previous` |

При `CrashLoopBackOff` контейнер работал и писал в логи, а при `CreateContainerConfigError` его не было вовсе, поэтому `kubectl logs` пуст. Причину покажет `kubectl describe pod`, например `Error: couldn't find key DATABASE_URL in Secret notes/notes-db`.

Есть тонкость. `envFrom` берёт все ключи, какие есть, и пропажу нужного не заметит: приложение споткнётся позже и в другом месте. А `secretKeyRef` на отсутствующий ключ даёт ошибку сразу, поэтому для важных настроек он надёжнее. Если нет самого Secret, падают оба способа. Ссылку можно объявить `optional: true`, тогда под запустится и без объекта; для строки подключения так не делают.

> **Главное:** нет ConfigMap, Secret или ключа: контейнер не создаётся; `CrashLoopBackOff` это упавший процесс, `CreateContainerConfigError` это не собранная конфигурация.
{: .key}

### Как применить изменённую конфигурацию

Ты поменял ConfigMap или Secret. Что сделать, чтобы приложение заработало по-новому?
Соберём правила обновления в порядок. Ты поменял ConfigMap или Secret. Что нужно сделать, чтобы приложение стало работать по-новому?

```mermaid
flowchart TD
    A["правка ConfigMap или Secret"] --> B{"подключён как env?"}
    B -->|да| C["kubectl rollout restart deployment/notes<br>старые поды заменяются новыми по одному, почти без простоя"]
    B -->|"нет (файл)"| D["kubelet обновит файл за 1-2 минуты;<br>программа должна перечитать файл (или тоже рестарт)"]
```

`kubectl rollout restart` создаёт новые поды тем же плавным обновлением (rolling update), что и в [уроке 5.2](02-pods-deployments.md): новый под запускается, становится готов, и только потом уходит старый. Новые поды читают актуальные значения. Простоя почти нет: в этом уроке у подов ещё нет проверки готовности, поэтому новый под может получить трафик за мгновение до того, как приложение открыло порт. Полностью без потерь выкатка проходит только с readiness-пробой ([урок 5.7](07-probes-resources-rollouts.md)).

Помнить про рестарт неудобно, поэтому в чартах Helm ([урок 5.9](09-helm.md)) в шаблон пода кладут аннотацию с хэшем (контрольной суммой) ConfigMap. Поменялось содержимое, поменялся шаблон, и Deployment сам начинает выкатку.

Ещё есть **`immutable: true`**: такой ConfigMap или Secret нельзя изменить, только создать заново. Это защищает от случайной правки (но не от чтения) и снижает нагрузку на API-сервер. Обновляют через новое имя, `notes-config-v2`: меняют ссылку в Deployment, начинается выкатка, а старый объект остаётся для отката.

> **Главное:** для переменных нужен `rollout restart`, для файлов достаточно подождать и перечитать; `immutable` защищает от правки, но не от чтения.
{: .key}

### Что куда положить: ConfigMap или Secret

Если значение можно спокойно показать в публичном репозитории или на экране проектора, это ConfigMap. Если его раскрытие даёт кому-то доступ или вред, это Secret. Для «Заметок»:

| Настройка | Пример | Куда | Почему |
|---|---|---|---|
| Тип хранилища | `STORE=postgres` | ConfigMap | не даёт доступа |
| Адрес для прослушивания | `HOST=0.0.0.0` | ConfigMap | обычный параметр |
| Порт | `PORT=8080` | ConfigMap | не секрет |
| Уровень логов | `LOG_LEVEL=info` | ConfigMap | меняется по ситуации |
| Версия в ответах | `APP_VERSION=0.4.0` | ConfigMap | справочная |
| Пароль базы | `POSTGRES_PASSWORD` | Secret | даёт доступ к данным |
| Строка подключения | `DATABASE_URL` | Secret | внутри пароль |

Адрес базы без пароля (`db:5432`) сам по себе не секрет, но в нашей строке подключения он склеен с паролем, а `app.py` ждёт одну строку, поэтому она целиком в Secret.

> **Главное:** можно показать на проекторе, это ConfigMap; раскрытие даёт доступ или вред, это Secret.
{: .key}

### Как проверить, что контейнер получил настройки

YAML показывает, что ты просил, а не что получил контейнер. Поэтому загляни внутрь: `kubectl -n notes exec deploy/notes -- printenv STORE LOG_LEVEL` напечатает `postgres` и `info`, по строке на имя. Если переменной нет, `printenv` для неё ничего не печатает и возвращает код 1.

Сравни с `kubectl -n notes get configmap notes-config -o yaml`: там то, что *должно* прийти. Расхождение почти всегда значит, что поды не перезапустили после правки.

> **Главное:** `get configmap` показывает, что должно прийти, а `printenv` в поде показывает, что пришло.
{: .key}

### Строка подключения к базе: `DATABASE_URL`

Приложение подключается к PostgreSQL по **строке подключения** (connection string) вида URL:

```text
postgresql://notes:s3cr3t@db:5432/notes
   |          |     |     |  |   |
 протокол  пользователь пароль хост порт база
```

`db` это короткое DNS-имя сервиса из [урока 5.5](05-storage-statefulset-postgres.md): под и база в одном namespace.

Символы вроде `/`, `@`, `:`, `+` имеют в URL особый смысл, поэтому в пароле их кодируют (`%2F`, `%40` и так далее), иначе разбор обрежет пароль не там. Проще генерировать пароль из шестнадцатеричных знаков командой `openssl rand -hex`.

Слабое место схемы: пароль записан в двух ключах (`POSTGRES_PASSWORD` и внутри `DATABASE_URL`), и копии могут разойтись. При смене меняй оба и сам пароль в базе (`ALTER USER`). Можно и собирать URL в Deployment: объявить в `env` выше по списку `DB_USER` и `DB_PASSWORD`, а затем `value: "postgresql://$(DB_USER):$(DB_PASSWORD)@db:5432/notes"`, `$(ИМЯ)` Kubernetes подставит сам. Мы оставляем готовую строку, так проще читать на первых шагах.

> **Главное:** строка подключения содержит пароль, поэтому её кладут в Secret; спецсимволы в пароле кодируют или берут пароль из hex-символов.
{: .key}

Теперь пора настроить «Заметки» на PostgreSQL.

## Практика

Вывод команд ниже собран по знанию формата, а не из твоего кластера: номера, имена подов и время у тебя будут другими, на это не обращай внимания, важна форма вывода.

Убедись, что кластер и namespace на месте. `kubectl config use-context kind-notes` переключает kubectl на твой учебный кластер (контекст это «какой кластер сейчас управляется»), `get pods` показывает поды:

```bash
kubectl config use-context kind-notes
kubectl -n notes get pods
```

Ожидается, что `postgres-0` в статусе `Running` (колонка `STATUS`) и `READY 1/1`. Учебные объекты этого урока называются `demo-*` и в конце удаляются.

### Задание 1. ConfigMap как переменные и как файлы

**Цель:** увидеть на практике, чем отличается обновление env-переменной от обновления файла.

**Предскажи:** ты подключишь один и тот же ConfigMap двумя способами и потом поменяешь в нём значение. Что изменится в поде: переменная, файл, оба или ничего?

<details markdown="1">
<summary>Ответ</summary>

Файл изменится (не сразу, kubelet синхронизирует тома периодически, до минуты-полутора). Переменная останется прежней до пересоздания пода.

</details>

**Шаги:**

1. Создай ConfigMap из литералов и посмотри его. `create configmap demo-config` создаёт объект с именем `demo-config`, каждый `--from-literal=КЛЮЧ=значение` добавляет одну пару, `-o yaml` выводит объект в виде YAML:

```bash
kubectl -n notes create configmap demo-config \
  --from-literal=LOG_LEVEL=info \
  --from-literal=GREETING=hello
kubectl -n notes get configmap demo-config -o yaml
```

2. Создай под, который получает ConfigMap обоими способами. Сохрани как `~/notes/k8s/demo-pod.yaml`. Образ `busybox:1.37.0` взят только ради shell и `cat`, а `command: ["sleep", "3600"]` заставляет контейнер спать час, чтобы под не завершился:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: demo-pod
  namespace: notes
spec:
  containers:
    - name: demo
      image: busybox:1.37.0
      command: ["sleep", "3600"]
      # Способ 1: все ключи как переменные окружения
      envFrom:
        - configMapRef:
            name: demo-config
      # Способ 2: ключи как файлы в каталоге
      volumeMounts:
        - name: cfg
          mountPath: /etc/demo
  volumes:
    - name: cfg
      configMap:
        name: demo-config
```

Разбор манифеста: `envFrom` с `configMapRef` превращает все ключи ConfigMap в переменные окружения, `volumeMounts` монтирует том `cfg` в `/etc/demo`, а `volumes` объявляет, что том `cfg` берётся из ConfigMap `demo-config`.

3. Запусти и проверь оба способа. `exec demo-pod -- sh -c '...'` запускает в контейнере shell с командой. Внутри: `echo "env: $LOG_LEVEL"` печатает переменную, `echo -n "file: "` печатает подпись без перевода строки, `cat /etc/demo/LOG_LEVEL` печатает файл, а последний `echo` добавляет перевод строки (в файле его нет):

```bash
kubectl apply -f ~/notes/k8s/demo-pod.yaml
kubectl -n notes wait --for=condition=Ready pod/demo-pod --timeout=90s
kubectl -n notes exec demo-pod -- sh -c 'echo "env: $LOG_LEVEL"; echo -n "file: "; cat /etc/demo/LOG_LEVEL; echo'
```

4. Поменяй значение и подожди: kubelet обновляет смонтированные файлы раз в минуту или две, поэтому ниже цикл проверки (до 3 минут). `patch --type merge -p '{"data":{"LOG_LEVEL":"debug"}}'` меняет только указанный ключ, остальное не трогает:

```bash
kubectl -n notes patch configmap demo-config --type merge -p '{"data":{"LOG_LEVEL":"debug"}}'
for i in $(seq 1 36); do
  kubectl -n notes exec demo-pod -- cat /etc/demo/LOG_LEVEL | grep -q debug && break
  sleep 5
done
kubectl -n notes exec demo-pod -- sh -c 'echo "env: $LOG_LEVEL"; echo -n "file: "; cat /etc/demo/LOG_LEVEL; echo'
```

**Что должно получиться:**

```text
env: info
file: info
```

и после правки:

```text
env: info
file: debug
```

**Как читать вывод:** первая строка это значение из переменной окружения, вторая из файла. После `get configmap -o yaml` ты увидишь в блоке `data` обе пары (`GREETING: hello` и `LOG_LEVEL: info`) и служебные поля `metadata` с временем создания и `uid`: они у тебя будут другими. Главное в результате: значения в первой строке и во второй разошлись, потому что окружение зафиксировано при старте, а том обновился.

**Объясни себе:**

- Почему файл обновился, а переменная нет?

**Типичные ошибки:**

- `error: failed to create configmap: configmaps "demo-config" already exists`: объект уже есть, удали `kubectl -n notes delete configmap demo-config` или используй `apply`.
- Файл не обновился через 10 секунд: kubelet синхронизирует тома с задержкой, подожди до двух минут. Ещё причина: если монтировать ключ через `subPath`, файл не обновляется вообще.

### Задание 2. Secret: base64 это не шифрование

**Цель:** создать Secret, прочитать его обратно и убедиться, что защиты нет.

Здесь ты увидишь ту самую ловушку, о которой шла речь в начале урока: пароль в Secret выглядит как набор случайных символов, но читается одной командой без всякого ключа.

**Предскажи:** что покажет `kubectl get secret -o yaml` для значения, которое ты задал как `CHANGE_ME`: сам текст, случайную строку или что-то, что нельзя расшифровать без ключа?

<details markdown="1">
<summary>Ответ</summary>

Строку в base64 (`Q0hBTkdFX01F`), которая декодируется без всякого ключа.

</details>

**Шаги:**

1. Создай Secret командой, значение не остаётся в файле. Ты уже знаешь `create secret generic`. `describe` показывает описание без значений:

```bash
kubectl -n notes create secret generic demo-secret \
  --from-literal=API_TOKEN=CHANGE_ME
kubectl -n notes get secret demo-secret -o yaml
kubectl -n notes describe secret demo-secret
```

2. Достань значение и декодируй. `-o jsonpath='{.data.API_TOKEN}'` вырезает из объекта одно поле (путь `data`, ключ `API_TOKEN`), `echo` в конце добавляет перевод строки, `| base64 -d` декодирует (`-d` от decode):

```bash
kubectl -n notes get secret demo-secret -o jsonpath='{.data.API_TOKEN}'; echo
kubectl -n notes get secret demo-secret -o jsonpath='{.data.API_TOKEN}' | base64 -d; echo
```

3. Сравни с `stringData` (значение обычным текстом, кластер сам кодирует). `cat <<'YAML' | kubectl apply -f -` подаёт текст манифеста на вход `kubectl apply`, `-f -` значит «читай манифест со стандартного ввода»:

```bash
cat <<'YAML' | kubectl apply -f -
apiVersion: v1
kind: Secret
metadata:
  name: demo-secret-2
  namespace: notes
type: Opaque
stringData:
  API_TOKEN: CHANGE_ME
YAML
kubectl -n notes get secret demo-secret-2 -o jsonpath='{.data.API_TOKEN}'; echo
```

**Что должно получиться:**

```text
Q0hBTkdFX01F
CHANGE_ME
Q0hBTkdFX01F
```

`describe` покажет только размеры значений, не сами значения:

```text
Name:         demo-secret
Namespace:    notes
Labels:       <none>
Annotations:  <none>

Type:  Opaque

Data
====
API_TOKEN:  9 bytes
```

**Как читать вывод:** `Q0hBTkdFX01F` это `CHANGE_ME` в base64 (разбор буквы за буквой был в теории), `base64 -d` возвращает исходный текст, а `stringData` даёт тот же результат в `data`, потому что кластер закодировал значение сам. В `describe` значения нет, только размер: `9 bytes` это длина слова `CHANGE_ME`.

**Объясни себе:**

- Кто в кластере может выполнить шаг 2 и почему это важно для RBAC?
- Чем `stringData` удобнее `data`, и почему оба варианта не подходят для git?

**Типичные ошибки:**

- `base64: invalid input`: в команду попал лишний символ, например перевод строки при копировании. Используй `jsonpath` и pipe, как выше.
- `error: failed to create secret secrets "demo-secret" already exists`: Secret уже создан, удали его или используй `--dry-run=client -o yaml | kubectl apply -f -`.

### Задание 3. Шаг проекта: «Заметки» работают на PostgreSQL

**Цель:** вынести конфигурацию `notes` в ConfigMap и Secret, переключить приложение на PostgreSQL и проверить, что заметки лежат в БД, а не в поде.

**Предскажи:** после переключения на `STORE=postgres` ты создашь заметку и удалишь все поды `notes`. Останется ли заметка?

<details markdown="1">
<summary>Ответ</summary>

Да. Данные теперь хранятся в PostgreSQL на PVC, а не в `emptyDir` пода.

</details>

**Шаги:**

1. Создай `k8s/base/50-configmap.yaml`. Это те же настройки, что «Заметки» раньше получали в `env` Deployment, только теперь они лежат отдельным объектом. `APP_VERSION` показывает версию приложения в ответах:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: notes-config
  namespace: notes
  labels:
    app.kubernetes.io/name: notes
data:
  # Хранилище: PostgreSQL вместо файла
  STORE: postgres
  # В контейнере слушаем все интерфейсы, порт всегда 8080
  HOST: 0.0.0.0
  PORT: "8080"
  LOG_LEVEL: info
  APP_VERSION: 0.4.0
```

Значение `PORT` в кавычках, потому что в ConfigMap значения только строки (разбор в теории). Поле `HOST: 0.0.0.0` значит «слушать на всех сетевых интерфейсах»: в контейнере иначе Service не достучится (см. [урок 2.1](../02-network/01-addresses-routes.md)).

2. Добавь в Secret `notes-db` ключ `DATABASE_URL`. Пароль уже задан в [уроке 5.5](05-storage-statefulset-postgres.md) и записан в базу, поэтому берём именно его: смена пароля в Secret не меняет пароль внутри уже созданной БД. Разбор команды: `PGPASS=$(...)` кладёт пароль в переменную shell (в историю команд он не попадает, потому что мы не набираем его сами); `patch secret notes-db --type merge -p '...'` добавляет один ключ и не трогает остальные; в `stringData` значение пишется обычным текстом, кластер сам закодирует его в base64; `${PGPASS}` подставляет пароль; `unset PGPASS` стирает переменную.

```bash
# Достаём пароль из существующего Secret
PGPASS=$(kubectl -n notes get secret notes-db -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)
# Добавляем ключ DATABASE_URL (POSTGRES_PASSWORD остаётся как есть)
kubectl -n notes patch secret notes-db --type merge \
  -p "{\"stringData\":{\"DATABASE_URL\":\"postgresql://notes:${PGPASS}@db:5432/notes\"}}"
unset PGPASS
kubectl -n notes describe secret notes-db
```

Манифест этого Secret в репозиторий не кладём. Адрес `db` короткий: под и БД в одном namespace, DNS из [урока 5.3](03-services-dns.md).

3. Замени `k8s/base/10-deployment.yaml` целиком. Метки остаются `app.kubernetes.io/name: notes`, как в [уроке 5.2](02-pods-deployments.md): селектор Deployment менять нельзя, и по нему находит поды Service из [урока 5.3](03-services-dns.md). Изменилось три вещи. Во-первых, добавлен `envFrom` с ConfigMap: все настройки теперь приходят оттуда. Во-вторых, `DATABASE_URL` берётся из Secret одним ключом (`secretKeyRef`), а не всем Secret. В-третьих, убраны прямые `env`-значения и том `emptyDir`: файловое хранилище больше не нужно. Подставь свой GitHub-пользователь вместо `<github-user>`:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes
  namespace: notes
  labels:
    app.kubernetes.io/name: notes
spec:
  replicas: 3
  selector:
    matchLabels:
      app.kubernetes.io/name: notes
  template:
    metadata:
      labels:
        app.kubernetes.io/name: notes
    spec:
      containers:
        - name: notes
          image: ghcr.io/<github-user>/notes:0.4.0
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
          # Обычные настройки: все ключи ConfigMap становятся переменными окружения
          envFrom:
            - configMapRef:
                name: notes-config
          # Секрет: только один ключ, а не весь Secret
          env:
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: notes-db
                  key: DATABASE_URL
```

4. Примени и дождись выкатки. `rollout status` ждёт, пока все поды обновятся, `exec deploy/notes` запускает команду в одном из подов Deployment, `printenv STORE LOG_LEVEL` печатает значения двух переменных:

```bash
kubectl apply -f ~/notes/k8s/base/50-configmap.yaml
kubectl apply -f ~/notes/k8s/base/10-deployment.yaml
kubectl -n notes rollout status deployment/notes
kubectl -n notes exec deploy/notes -- printenv STORE LOG_LEVEL
```

5. Создай заметку, пересоздай поды и прочитай заметки снова. `port-forward` пробрасывает порт сервиса на твой компьютер, `&` запускает его в фоне, `$!` это номер фонового процесса, `kill` его останавливает. `curl -s -X POST localhost:8080/notes -d '{...}'` отправляет заметку, `curl -s localhost:8080/notes` читает список:

```bash
kubectl -n notes port-forward svc/notes 8080:8080 >/dev/null &
PF=$!
sleep 2
curl -s -X POST localhost:8080/notes -d '{"text":"first in postgres"}'; echo
kill $PF
kubectl -n notes delete pod -l app.kubernetes.io/name=notes
kubectl -n notes rollout status deployment/notes
kubectl -n notes port-forward svc/notes 8080:8080 >/dev/null &
PF=$!
sleep 2
curl -s localhost:8080/notes; echo
kill $PF
```

6. Проверь, что переменные не обновляются сами, и примени изменение перезапуском:

```bash
kubectl -n notes patch configmap notes-config --type merge -p '{"data":{"LOG_LEVEL":"debug"}}'
kubectl -n notes exec deploy/notes -- printenv LOG_LEVEL
kubectl -n notes rollout restart deployment/notes
kubectl -n notes rollout status deployment/notes
kubectl -n notes exec deploy/notes -- printenv LOG_LEVEL
```

7. Верни `LOG_LEVEL: info` (`kubectl apply -f ~/notes/k8s/base/50-configmap.yaml`, затем `kubectl -n notes rollout restart deployment/notes`) и убери учебные объекты:

```bash
kubectl -n notes delete pod demo-pod
kubectl -n notes delete configmap demo-config
kubectl -n notes delete secret demo-secret demo-secret-2
rm -f ~/notes/k8s/demo-pod.yaml
```

**Что должно получиться:**

```text
Name:         notes-db
Namespace:    notes
...
Data
====
DATABASE_URL:       81 bytes
POSTGRES_PASSWORD:  48 bytes
```

Дальше выкатка и переменные:

```text
Waiting for deployment "notes" rollout to finish: 1 out of 3 new replicas have been updated...
Waiting for deployment "notes" rollout to finish: 2 out of 3 new replicas have been updated...
Waiting for deployment "notes" rollout to finish: 1 old replicas are pending termination...
deployment "notes" successfully rolled out
postgres
info
{"id": 2}
[{"id": 1, "text": "первая заметка в кластере", "created_at": "2026-09-29T09:41:07.512348+00:00"}, {"id": 2, "text": "first in postgres", "created_at": "2026-09-29T10:00:00.123456+00:00"}]
info
deployment "notes" successfully rolled out
debug
```

**Как читать вывод:** строки `Waiting for deployment...` печатает `rollout status`, пока идёт замена подов; их число и порядок у тебя будут другими, важна последняя строка `successfully rolled out`. Дальше `81 bytes` это длина строки подключения (пароль 48 символов плюс `postgresql://notes:` и `@db:5432/notes`), а `POSTGRES_PASSWORD` остался прежним. `printenv` печатает значения: `postgres` и `info`. Заметка получила `id` 2, потому что заметка с `id` 1 («первая заметка в кластере») осталась в базе с [урока 5.5](05-storage-statefulset-postgres.md), а это подтверждает, что данные лежат в PostgreSQL и пережили пересоздание подов. Время `created_at` и значения `id` у тебя могут отличаться. Строка `info` сразу после `patch` показывает, что переменная не обновилась; `debug` появилась только после `rollout restart`.

Манифесты лежат в твоём репозитории `~/notes/k8s/base/`. После этого шага долг проекта: Secret хранится в кластере как base64 и вне git, закроется в [уроке 9.2](../09-secrets-gitops/02-vault-k8s-eso.md).

**Объясни себе:**

- Почему шаг 6 показал старое значение сразу после `patch`?
- Что будет, если пересоздать Secret `notes-db` с другим `POSTGRES_PASSWORD`, а БД не трогать?
- Почему Deployment берёт из Secret один ключ через `secretKeyRef`, а не весь Secret через `envFrom`?

**Типичные ошибки:**

- `Error: couldn't find key DATABASE_URL in Secret notes/notes-db` (статус пода `CreateContainerConfigError`): в Secret нет ключа `DATABASE_URL`. Повтори шаг 2.
- `ERROR ошибка хранилища: connection failed: connection to server at "10.244.2.7", port 5432 failed: FATAL:  password authentication failed for user "notes"` (в `kubectl logs deploy/notes`): в `DATABASE_URL` не тот пароль, что внутри БД. Возьми пароль из `POSTGRES_PASSWORD` (шаг 2), а не придумывай новый.
- Пароль содержит `/`, `@` или `+`: такой символ ломает разбор URL. Генерируй пароли `openssl rand -hex`: только цифры и буквы `a-f`.
- `The Deployment "notes" is invalid: spec.selector: Invalid value ... field is immutable`: в Deployment изменили `selector`. Верни `app.kubernetes.io/name: notes`, как в уроке 5.2.
- `curl: (7) Failed to connect to localhost port 8080`: `port-forward` ещё не успел запуститься или уже завершён. Запусти его заново и подожди пару секунд.

> Нейросеть уверенно говорит «подождите минуту» про переменные окружения, а они сами не обновляются. Сверяй `get configmap` и `printenv` в поде, и не вставляй в чат настоящие значения секретов.
{: .ai}

## Сломай и почини

В этом разделе ты тренируешь главный навык дежурного: по симптому найти причину. Скрипт сам ломает конфигурацию «Заметок» в кластере, не заглядывай в него: диагностика и есть упражнение. Он работает только в namespace `notes` (Deployment `notes`, ConfigMap `notes-config`, Secret `notes-db`), запускай его на своём kind-кластере после задания 3.

Скачай скрипт. У curl флаг `-f` означает «при ошибке сервера не сохраняй страницу с ошибкой», `-L` разрешает переходить по перенаправлениям, `-o` задаёт имя файла:

```bash
curl -fsSL -o /tmp/break-5.6.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.6/break.sh
echo "50f4062df291fcec70b14793679d69204d21faed97647272d958ead65bd131ee  /tmp/break-5.6.sh" | shasum -a 256 -c
bash /tmp/break-5.6.sh 1
```

Строка с `shasum` сверяет контрольную сумму скачанного файла: если она не совпала, файл не тот, и запускать его не надо. На работе чужой скрипт сначала читают и только потом запускают. Здесь мы его не читаем лишь потому, что внутри ответ к упражнению; если контрольная сумма поменялась после обновления курса, прочитай скрипт после того, как разберёшь сценарий.

Сценарии: `1`, `2` и `3`. Запуск без `sudo`. Проходи по одному: запусти, найди причину, почини сам или командой `bash /tmp/break-5.6.sh fix`, потом бери следующий. Пока сценарий не исправлен, следующий скрипт не запустит. В конце выполни `fix` и удали скрипт: `rm /tmp/break-5.6.sh`.

### Симптом

- **Сценарий 1.** После правки конфигурации выкатка застряла: часть подов `notes` в статусе `CreateContainerConfigError`, при этом старые поды ещё работают.
- **Сценарий 2.** Все поды `Running`, но `POST /notes` отвечает ошибкой 500 и заметки не сохраняются.
- **Сценарий 3.** В ConfigMap `notes-config` записано `LOG_LEVEL: debug`, а приложение пишет логи как раньше, на уровне `info`.

### Гипотезы

Прежде чем проверять, выпиши хотя бы по две возможные причины для каждого симптома:

1. Под не стартует: ссылка на ключ или объект конфигурации указывает в пустоту (нет ключа в Secret, нет ConfigMap, опечатка в имени).
2. Под запущен, но приложение не может работать с БД: адрес или пароль в `DATABASE_URL` неверны, база не отвечает.
3. Конфигурацию поменяли, а поды работают по-старому: значение зафиксировано при старте, поды не перезапущены.

### Проверки

Разбор: `describe pod ... | grep -A8 Events` печатает строку `Events` и восемь строк после неё (`-A8`, After 8), `logs deploy/notes --tail=20` берёт 20 последних строк журнала одного из подов, `sort` сортирует вывод, `grep -E 'A|B'` оставляет строки с любым из слов. Значение `DATABASE_URL` содержит пароль: не вставляй его в чаты, смотри только хост.

```bash
kubectl -n notes get pods
kubectl -n notes describe pod -l app.kubernetes.io/name=notes | grep -A8 Events
kubectl -n notes logs deploy/notes --tail=20
kubectl -n notes get secret notes-db -o jsonpath='{.data.DATABASE_URL}' | base64 -d | sed 's|//[^@]*@|//***@|'; echo
kubectl -n notes get configmap notes-config -o yaml
kubectl -n notes exec deploy/notes -- printenv | sort | grep -E 'STORE|LOG_LEVEL'
```

Команда `sed 's|//[^@]*@|//***@|'` заменяет всё между `//` и `@` (пользователь и пароль) на звёздочки, чтобы пароль не показывался на экране.

**Как читать вывод:** в `Events` строка `Warning ... Error: couldn't find key ...` сразу называет пропавший объект. Если поды `Running`, а заметки не сохраняются, смотри `logs`: ошибка подключения к базе называет проблему (неверное имя хоста или пароль). Если значение в ConfigMap и в `printenv` расходятся, поды нужно перезапустить.

### Исправление

<details markdown="1">
<summary>Разбор всех сценариев</summary>

**Сценарий 1: `CreateContainerConfigError`.**

`get pods` показывает у нового пода `CreateContainerConfigError`, а `logs` пусты (контейнера не было). В `describe` в событиях:

```text
Error: couldn't find key DATABASE_URL in Secret notes/notes-db
```

В Secret нет ключа. Старые поды остались, потому что обновление не заменяет их, пока новые не готовы. Добавь ключ обратно, как в шаге 2 задания 3, и примени `kubectl -n notes rollout restart deployment/notes`: новые поды соберут окружение и запустятся.

**Сценарий 2: неверный `DATABASE_URL`.**

Поды `Running`, потому что проб готовности ещё нет (они появятся в [уроке 5.7](07-probes-resources-rollouts.md)), но `POST /notes` отвечает 500. В логах ошибка подключения: `failed to resolve host 'db1'` (ошибочное имя хоста). Сравни хост в `DATABASE_URL` с именем Service `db` и при необходимости с паролем в `POSTGRES_PASSWORD`. Исправь ключ в Secret и перезапусти поды: переменные читаются только при старте.

**Сценарий 3: ConfigMap изменён, поды не перезапущены.**

Ты видишь, что в ConfigMap `LOG_LEVEL: debug`, а `printenv` в поде показывает `info`. Ничего не сломано, так работают переменные окружения. Выполни `kubectl -n notes rollout restart deployment/notes`. Запомни урок: после любой правки ConfigMap или Secret, подключённых переменными, нужен рестарт.

</details>

## ИИ в помощь

Нейросеть хорошо объясняет разницу между ConfigMap и Secret и разбирает события пода, но настоящие значения секретов ей показывать нельзя. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** выяснить, почему под не стартует из-за конфигурации.

```text
Я учу Kubernetes. Под в статусе CreateContainerConfigError. Вот блок Events из kubectl describe pod:
<вставь строки без значений секретов>
Объясни, чего не нашёл kubelet (ConfigMap, Secret или ключ), и дай три проверки от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей статусов из теории: логов нет, причина в событиях. Типичная ошибка: нейросеть предлагает смотреть `kubectl logs`, а контейнера не было.

**Задача:** разобрать, почему приложение не подхватило новую конфигурацию.

```text
Я поменял ConfigMap notes-config, а приложение работает по-старому. ConfigMap подключён <вставь:
через envFrom, через env или как файл>. Объясни, почему так, и как применить значение.
```
{: .wrap}

**Проверь ответ:** сравни `kubectl get configmap -o yaml` и `kubectl exec ... printenv`. Типичная ошибка: нейросеть говорит «подождите минуту» про переменные окружения, а они сами не обновляются.

**Задача:** оформить настройки приложения в ConfigMap и Secret.

```text
Вот список настроек приложения: <вставь имена и назначение, без значений секретов>.
Разнеси их по ConfigMap и Secret с пояснением и напиши манифесты. Для паролей оставь заглушки CHANGE_ME.
```
{: .wrap}

**Проверь ответ:** убедись, что строка подключения с паролем лежит в Secret, числа в ConfigMap в кавычках, а в манифесте нет настоящих значений. Типичная ошибка: пароль в ConfigMap «потому что кластер закрытый».

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Конфигурация | Настройки приложения, которые различаются между окружениями: адреса, уровень логов, пароли |
| Переменная окружения | Пара «имя = значение», которую система передаёт программе при запуске; значение всегда строка |
| ConfigMap | Объект Kubernetes с обычными настройками в виде пар «ключ: значение» |
| Secret | Объект для паролей и токенов; значения хранит в base64, защита строится на правах доступа |
| base64 | Способ записи любых байтов буквами и цифрами; обратим без ключа, это не шифрование |
| Кодирование и шифрование | Кодирование обратимо для всех, шифрование только для владельца ключа |
| `envFrom` | Подключить все ключи ConfigMap или Secret как переменные окружения |
| `configMapKeyRef`, `secretKeyRef` | Взять один ключ из ConfigMap или Secret в одну переменную |
| `stringData` | Поле Secret, где значение пишется обычным текстом, а кластер сам кодирует его в `data` |
| Том с ConfigMap | Каждый ключ появляется файлом в каталоге; файл обновляется сам, переменная нет |
| `subPath` | Монтирование одного файла из тома; такой файл никогда не обновляется автоматически |
| `CreateContainerConfigError` | Статус пода: контейнер не создан, потому что нет ConfigMap, Secret или ключа |
| `optional: true` | Ссылка на конфигурацию, отсутствие которой не мешает запуску |
| `rollout restart` | Заменить поды новыми тем же плавным обновлением, чтобы они перечитали конфигурацию |
| `immutable: true` | ConfigMap или Secret нельзя изменить, только заменить новым объектом |
| Принцип наименьших привилегий | Каждому даётся доступ только к тому, что нужно для работы |
| Строка подключения | URL вида `postgresql://пользователь:пароль@хост:порт/база` |
| etcd | База данных, где кластер хранит всё своё состояние, включая Secret |
| RBAC | Правила, кто в кластере что может делать с какими объектами |
| Реестр образов (registry) | Хранилище образов, откуда узлы скачивают образы для запуска |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

Проверено командами на этом курсе (без кластера Kubernetes):

- манифесты ConfigMap, Deployment и Pod из урока: `kubeconform -strict` без замечаний; неверный ConfigMap (число без кавычек в `data`) `kubeconform` отклоняет: `got number, want null or string`;
- base64 разбор `CHANGE_ME` и `cGFzc3dvcmQ=` проверен командой `base64`;
- скрипт `break/5.6/break.sh`: `shellcheck` без замечаний, логика проверена чтением, в кластере не запускался.

Не прогонялось в кластере kind, вывод команд `kubectl` взят из предыдущей редакции урока и сверен по знанию формата (значения `AGE`, `uid`, время в `created_at` и `id` у тебя будут другими):

- kind: v0.33.0, Kubernetes: 1.36.4 (образ узла `kindest/node:v1.36.4` с дайджестом из релиза kind v0.33.0), kubectl: 1.37.1;
- PostgreSQL: 18 (образ `postgres:18`), busybox: 1.37.0;
- приложение «Заметки»: v4, образ `notes:0.4.0`.

## Итог урока: ты умеешь

- [ ] объяснить, почему настройки отделяют от образа, и что переменная окружения фиксируется при старте
- [ ] создать ConfigMap из литералов и манифеста и подключить его переменными и файлами
- [ ] создать Secret командой и прочитать значение через `jsonpath` и `base64 -d`
- [ ] объяснить, почему base64 не шифрование и что реально защищает Secret
- [ ] отличить `CreateContainerConfigError` от `CrashLoopBackOff` и найти причину через `describe`
- [ ] применить изменённую конфигурацию через `rollout restart`
- [ ] подключить в Deployment ConfigMap через `envFrom` и один ключ Secret через `secretKeyRef`
- [ ] назвать варианты хранения секретов вне git

**Дальше:** [Урок 5.7: Пробы, ресурсы и обновление без простоя](07-probes-resources-rollouts.md)
