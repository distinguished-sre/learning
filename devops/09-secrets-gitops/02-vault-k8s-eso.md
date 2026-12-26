---
layout: lesson
title: "Секреты в Kubernetes: Vault и External Secrets Operator"
topic: 9
lesson: "9.2"
time: "3 ч"
---

## Зачем это нужно

В [уроке 5.6](../05-kubernetes/06-config-secrets.md) пароль базы жил в Kubernetes Secret, созданном командой, а значения там записаны в base64, то есть почти открытым текстом (base64 это способ записи, а не шифр). Положи такой манифест в git, и пароль утёк ([урок 9.1](01-secrets-problem-vault.md)):

```text
data:
  password: cGFzc3dvcmQxMjM=
```

На вид набор букв, но читается обратно в `password123` без всякого ключа.

В Vault пароль уже лежит безопасно, а приложение в кластере ходить в Vault не умеет: ему нужен обычный Secret. Связку делает External Secrets Operator (ESO): программа внутри кластера с доступом к Vault, которая сама создаёт и обновляет Secret. В git остаётся только заявка «возьми по такому пути из Vault такие-то поля и сложи в Secret с таким-то именем». Без ESO пришлось бы копировать пароль руками после каждой смены.

Шаг проекта: ESO ставится в кластер, в Helm-чарте «Заметок» появляется `ExternalSecret notes-db` (chart 0.4.0), ручной Secret удаляется, пароль базы в git и в манифестах платформы больше не хранится.

## Что нужно знать

- [Урок 9.1: проблема секретов и Vault](01-secrets-problem-vault.md): Vault в кластере, `secret/notes/db`, политика `notes-read`, метод входа `kubernetes` и роль `notes`, запечатывание.
- [Урок 5.6: ConfigMap и Secret](../05-kubernetes/06-config-secrets.md): Secret `notes-db`, `envFrom`, почему base64 не шифрование.
- [Урок 5.9: Helm](../05-kubernetes/09-helm.md): чарт `helm/notes`, `values.yaml`, `helm upgrade`.
- [Урок 5.12: безопасность Kubernetes](../05-kubernetes/12-k8s-security.md): ServiceAccount (учётная запись программы внутри кластера, как пропуск сотрудника, только для программы) и RBAC (правила «кто что может делать в кластере»).
- [Урок 5.13: диагностика Kubernetes](../05-kubernetes/13-k8s-troubleshooting.md): `describe`, события, логи контроллеров.
- [Урок 5.5: StatefulSet с PostgreSQL](../05-kubernetes/05-storage-statefulset-postgres.md): пароль в базе задаётся при первой инициализации тома.

## Картина целиком

Представь курьерскую службу. Ты, как заказчик, не ездишь на склад сам: пишешь заявку «привезите из ячейки 42 коробку и положите её на мой стол». Курьер знает адрес склада, имеет пропуск и привозит коробку. Через час он проверяет, не заменили ли содержимое на складе, и если заменили, привозит новое.

Здесь склад это Vault, ячейка это `secret/notes/db`, курьер это ESO, заявка это ресурс `ExternalSecret` (объект Kubernetes с описанием «что и откуда взять»), а стол это обычный Secret в кластере, из которого приложение берёт пароль как обычно. Приложение про склад ничего не знает. Курьер сам с приложением не говорит: если содержимое коробки поменялось, работающая программа увидит новое значение только после перезапуска.

```mermaid
flowchart LR
    %% look file: ES CS | app: C POD | data: SEC V | main: C
    subgraph G["git: только описания"]
        ES["ExternalSecret<br>взять notes/db из vault-backend, собрать Secret notes-db"]
        CS["ClusterSecretStore<br>адрес Vault, вход по роли notes"]
    end
    subgraph K["кластер kind-notes"]
        C["Контроллер ESO<br>namespace external-secrets"]
        SEC["Secret notes-db<br>namespace notes"]
        POD["Под notes"]
    end
    V[("Vault<br>secret/notes/db")]
    ES -->|"1. заявка"| C
    CS -->|"1. адрес и доступ"| C
    C -->|"2. вход по SA"| V
    V -->|"3. значения"| C
    C -->|"4. создать или обновить"| SEC
    SEC -->|"env"| POD
```

Три слова, которые понадобятся дальше.

- **Контроллер** (controller) это программа-цикл: сравнивает описанное в объектах с тем, что есть на деле, и исправляет разницу. Один проход называют reconcile (сверка).
- **CRD** (Custom Resource Definition) регистрирует в Kubernetes новый вид объектов, например `ExternalSecret`. Без неё API-сервер этого слова не поймёт и объект отклонит.
- **Оператор** (operator) это контроллер вместе со своими CRD. ESO как раз оператор, его ставят одним Helm-чартом.

## Теория

### Зачем нужна связка: Secret в кластере и Vault снаружи

Kubernetes умеет давать поду переменные и файлы из объектов ConfigMap и Secret. Vault умеет безопасно хранить секреты. Моста между ними нет, и без него остаются два плохих варианта: класть Secret-манифест в git или создавать Secret руками, без истории и повторяемости.

ESO строит мост так: копирует значения из Vault в обычный Secret, поэтому приложение не меняется, и `env` с `secretKeyRef` из [5.6](../05-kubernetes/06-config-secrets.md) работает как раньше. Паролей он не хранит: источник правды остаётся в Vault, а Secret в кластере это обновляемая копия. Другие способы сравним в разделе про etcd.

> **Главное:** ESO копирует значения из Vault в обычный Secret, источником правды остаётся Vault.
{: .key}

### Оператор и CRD: как Kubernetes учат новым словам

Объекта «возьми значение из Vault» в Kubernetes нет. Чтобы не переписывать Kubernetes, ему добавляют новый вид объектов и программу, которая с ним работает. После регистрации CRD команда `kubectl get externalsecrets` работает так же, как `kubectl get pods`.

Ты создаёшь `ExternalSecret notes-db`. API-сервер сохраняет объект, но сам ничего с ним не делает. Контроллер ESO замечает его, идёт в Vault, собирает Secret и пишет результат в статус (`SecretSynced`).

> **Прикинь сам:** ты удалил руками Secret `notes-db`, который создал ESO. Что будет через минуту?
{: .predict}

Secret вернётся. Контроллер подписан на изменения объектов (watch) и замечает пропажу почти сразу. `refreshInterval` нужен для другого: по нему ESO заново читает Vault, чтобы подхватить изменённое значение.

CRD и оператор ставятся один раз на весь кластер, а `ExternalSecret` каждое приложение создаёт у себя.

> **Главное:** CRD добавляет новое слово в словарь API, а оператор следит за объектами этого вида и приводит кластер в соответствие.
{: .key}

### Порядок установки: сначала оператор, потом заявки

Заявку «на будущее» Kubernetes не принимает: объект неизвестного вида он сразу отклоняет. Поэтому порядок такой: ставим ESO (появляются CRD и контроллер), создаём `ClusterSecretStore`, ставим чарт приложения с `ExternalSecret`.

Если коллега сделает `helm upgrade notes helm/notes --set externalSecret.enabled=true` в кластере без ESO, Helm ответит `no matches for kind "ExternalSecret" in version "external-secrets.io/v1"`. Чарт цел, в кластере нет нужного CRD. По той же причине `kubectl get externalsecrets` скажет `the server doesn't have a resource type "externalsecrets"`. Выключатель `externalSecret.enabled` как раз нужен, чтобы чарт работал и без ESO.

> **Главное:** сначала оператор с CRD, потом хранилище, потом приложение с `ExternalSecret`.
{: .key}

### Два ресурса ESO: где хранилище и что взять

**`ClusterSecretStore`** описывает **подключение**: адрес Vault, путь движка, способ входа. Он виден из любого namespace (об этом слово cluster), и его ведёт платформа. Если хранилище нужно только одному namespace, берут `SecretStore`.

**`ExternalSecret`** лежит рядом с приложением и описывает **что взять**: по какому пути, из какого хранилища и в Secret с каким именем.

Разбор поле за полем (пример из задания 3):

```yaml
apiVersion: external-secrets.io/v1     # группа и версия CRD, добавленные оператором
kind: ExternalSecret
metadata:
  name: demo
  namespace: notes                     # куда положить итоговый Secret
spec:
  refreshInterval: 1m                  # как часто заново читать Vault
  secretStoreRef:
    name: vault-backend                # какое хранилище использовать
    kind: ClusterSecretStore
  target:
    name: demo                         # имя создаваемого Secret
  dataFrom:
    - extract:
        key: notes/demo                # путь в Vault БЕЗ "secret/" и БЕЗ "data/"
```

- `key: notes/demo`: только путь внутри движка. KV v2 смонтирован на `secret/` ([урок 9.1](01-secrets-problem-vault.md)), и ESO знает это из `ClusterSecretStore`, поэтому `secret/` и `data/` он добавит сам.
- `dataFrom.extract`: взять все пары «ключ-значение» и сделать из каждой ключ в Secret. Есть в Vault `token=first`, появится ключ `token`.
- `refreshInterval`: как часто перечитывать Vault. Для пароля базы разумно раз в час.

Secret создаётся в том же namespace, где лежит `ExternalSecret`: из `notes` положить его в `default` нельзя. А `ClusterSecretStore` секретов не хранит, в нём только способ подключения.

> **Главное:** `ClusterSecretStore` отвечает «где», `ExternalSecret` отвечает «что», и в `key` пишут путь без `secret/` и `data/`.
{: .key}

> **Проверь понимание:** в поле `key` ты написал `data/notes/db`. Что произойдёт?

<details markdown="1">
<summary>Ответ</summary>

ESO сам добавит `secret/data/` в начало, получится `secret/data/data/notes/db`, а такого секрета нет: ошибка `Secret does not exist`. Пиши `notes/db`. Префикс `secret/` ESO бы срезал и всё заработало, но в курсе путь всегда короткий: так нет путаницы с папкой, которая сама называется `secret`.

</details>

### Как ESO входит в Vault без пароля: Kubernetes auth

Чтобы читать секреты, ESO нужен токен Vault. Класть его в ещё один Secret значит получить «проблему первого секрета» из [урока 9.1](01-secrets-problem-vault.md). Вместо этого ESO доказывает, кто он, тем, что уже выдал кластер.

- **ServiceAccount** (SA) это учётная запись программы внутри кластера; у нас есть SA `notes` в namespace `notes` ([урок 5.12](../05-kubernetes/12-k8s-security.md)).
- **JWT** это подписанный токен, где записано, кто он и кем выдан ([урок 9.1](01-secrets-problem-vault.md)). Kubernetes выдаёт такой токен для SA.
- **TokenReview** это вопрос к API-серверу Kubernetes: «этот токен настоящий? чей он?».
Шаги входа. На схеме стрелки слева направо это вопросы, справа налево ответы; `POST` это тип HTTP-запроса «отправить данные» ([урок 2.4](../02-network/04-http.md)), здесь «вот мой JWT и имя роли, впусти»:

```mermaid
sequenceDiagram
    %% look app: E K | data: V | ok: #6
    participant E as ESO
    participant V as Vault
    participant K as API-сервер Kubernetes
    E->>K: 1. короткий JWT для SA notes/notes
    K-->>E: JWT, живёт минуты
    E->>V: 2. POST auth/kubernetes/login, role=notes, jwt=...
    V->>K: 3. TokenReview: JWT настоящий?
    K-->>V: да: SA notes, ns notes
    Note over V: 4. сверка с ролью notes: SA=notes и ns=notes
    V-->>E: 5. токен Vault, политика notes-read, TTL 1 час
    E->>V: 6. чтение secret/data/notes/db с этим токеном
```

Роль `notes` в Vault мы создали в [уроке 9.1](01-secrets-problem-vault.md) (шаг 5 скрипта `seed-vault.sh`): она привязана к SA `notes` в namespace `notes` и к политике `notes-read`. Токен, который получит ESO, умеет читать только `secret/data/notes/*`.

Личность здесь это **пара «имя + namespace»**: в разных namespace могут быть SA с одним именем. Любое несовпадение даёт отказ, и по тексту видно, какое:

| Что сделал | Ответ Vault |
|---|---|
| в `ClusterSecretStore` указал `role: notes-typo` | `invalid role name "notes-typo"` |
| SA `notes` из namespace `default` (роль привязана к namespace `notes`) | `namespace not authorized` |
| SA с другим именем, но в `notes` | `service account name not authorized` |
| всё совпало, но политика роли не покрывает путь | `permission denied` уже после входа (код 403, но в запросе к `secret/data/...`) |

> **Главное:** вход по JWT ServiceAccount: Vault проверяет его у API-сервера и сверяет пару «имя и namespace» с ролью.
{: .key}

### Отказ бывает двух видов: «кто ты» и «что тебе можно»

У защиты два вопроса, и задаются они по очереди. **Аутентификация** (authentication) подтверждает личность, **авторизация** (authorization) проверяет права. ESO проходит обе, и на каждой своя ошибка:

```mermaid
flowchart LR
    %% look bad: X1 X2
    A["1. Логин<br>auth/kubernetes/login"] -->|"успех: токен Vault"| B["2. Чтение<br>secret/data/notes/db"]
    A -.->|"нет роли, чужой SA или namespace"| X1["Отказ на входе: кто ты<br>400 invalid role name, not authorized"]
    B -.->|"политика не разрешает путь"| X2["Отказ на чтении: что тебе можно<br>403 permission denied"]
```

> **Оговорка:** код 403 отдаёт и сам вход через `auth/kubernetes/login` при неверном JWT или неудачном TokenReview. Поэтому смотри не только код, а URL запроса и текст ошибки.

Например, ESO вошёл ролью `notes` и читает `secret/data/billing/card`. Политика `notes-read` покрывает только `secret/data/notes/*`, поэтому придёт `403 permission denied`: вход прошёл, смотри политику (`vault policy read notes-read`). А если роли `notes` нет вообще, Vault ответит `400 invalid role name`, и до политики дело не дойдёт.

> **Главное:** аутентификация отвечает «кто ты», авторизация «что тебе можно», и текст ошибки показывает, на каком слое отказ.
{: .key}

### Как часто ESO спрашивает Vault: интервал и его цена

От `refreshInterval` зависят две вещи: как быстро новый пароль дойдёт до кластера и сколько запросов получит Vault. Каждое чтение это запрос, и он пишется в аудит. На 50 секретов интервал `1h` даёт 50 запросов в час, а `1m` уже 3000. В учебных заданиях ставим `1m`, чтобы увидеть ротацию своими глазами, а в рабочем чарте `1h`.

> **Прикинь сам:** у тебя 200 `ExternalSecret` и `refreshInterval: 30s`. Сколько запросов в час получит Vault?
{: .predict}

200 × 120 = 24 000. Это много: берут `1h` и при нужде ускоряют разово аннотацией `force-sync` (annotation: пометка на объекте; увидев новое значение, ESO читает Vault сразу).

На приложение интервал не влияет: он определяет только, когда обновится Secret.

> **Главное:** интервал это компромисс между свежестью секрета и нагрузкой на Vault, а на приложение он не влияет.
{: .key}

### Из чего собирается итоговый Secret: шаблон и владение

В Vault лежат три поля: `username`, `password`, `database`, а приложению нужна одна строка подключения `DATABASE_URL` ([урок 4.5](../04-docker/05-compose-postgres.md)). Для этого есть поле `target.template`: в нём пишут, какие ключи будут в Secret и что в них подставить. Синтаксис это шаблоны Go: двойные фигурные скобки и точка перед именем поля.

Из `username=notes`, `password=a+b/c=`, `database=notes` шаблон собирает `postgresql://notes:ПАРОЛЬ@db:5432/notes`. Но `+`, `/`, `=` в URL имеют особый смысл, и строка распадётся не там. Поэтому пароль пропускают через функцию `urlquery`, она заменяет спецсимволы на `%`-коды:

| Символ | `+` | `/` | `=` |
|---|---|---|---|
| код в URL | `%2B` | `%2F` | `%3D` |

URL остаётся корректным: `postgresql://notes:a%2Bb%2Fc%3D@db:5432/notes`. Проще сразу генерировать пароль без спецсимволов (`openssl rand -hex 24`, так делает `seed-vault.sh`), а `urlquery` оставить страховкой на случай пароля из другого источника. Вставляют её только там, где значение идёт в URL: в `POSTGRES_PASSWORD` она испортила бы пароль.

**Владение.** Поле `creationPolicy: Owner` означает, что ESO **владеет** созданным Secret: создаёт, обновляет и удаляет его вместе с `ExternalSecret`. Отсюда две ловушки:

1. Если Secret с таким именем уже создан руками, ESO присвоит его себе и перезапишет данными из Vault (лишние ключи пропадут). Ошибка будет, только если Secret принадлежит другому `ExternalSecret`. Ручной Secret лучше удалить заранее, чтобы не гадать, чьи в нём значения.
2. Если удалить `ExternalSecret`, исчезнет и Secret, и новые поды упадут с `CreateContainerConfigError` (Kubernetes не нашёл Secret для переменных, [урок 5.13](../05-kubernetes/13-k8s-troubleshooting.md)).

**Ещё ловушка: две пары скобок.** Helm тоже пишет шаблоны в двойных фигурных скобках и попытается выполнить шаблон ESO сам. Поэтому внутренние скобки передают ему как строку: {% raw %}`{{ "{{ .username }}" }}`{% endraw %}. Helm выведет строку, а ESO получит готовый шаблон (задание 4).

> **Главное:** шаблон собирает из полей Vault нужные приложению строки, а `Owner` связывает жизнь Secret с `ExternalSecret`.
{: .key}

### Весь путь на одном примере с настоящими значениями

При любой проблеме я иду по пути значения сверху вниз и ищу первый шаг, который не выполнился. Пусть в `secret/notes/db` лежат `username = notes`, `password = a+b/c=`, `database = notes`.

1. **Заявка.** ESO берёт из `ExternalSecret` хранилище `vault-backend` и путь `notes/db` (поле `dataFrom.extract.key`).
2. **Вход.** Получает токен Vault с политикой `notes-read` на час. Истечёт, войдёт заново.
3. **Чтение** `secret/data/notes/db`, в ответе три пары.
4. **Шаблон.** `DATABASE_URL` получает пароль с `%`-кодами, а `POSTGRES_PASSWORD` сырое `a+b/c=`.
5. **Запись** в Secret `notes-db` в namespace `notes`: два ключа, значения в base64.
6. **Статус** `ExternalSecret`: `SecretSynced`, время синхронизации и версия секрета.

Шаги 1 и 6 видны в `kubectl get externalsecret`, шаги 2 и 3 в событиях `describe` (там текст ответа Vault), шаги 4 и 5 в самом Secret: `kubectl -n notes get secret notes-db -o jsonpath='{.data.DATABASE_URL}' | base64 -d`.

> **Главное:** каждое значение проходит путь: Vault, шаблон, Secret, переменная пода, и на каждом шаге его можно проверить.
{: .key}

### Как читать статус ExternalSecret

У ESO нет окна с индикатором: о себе он сообщает в статусе объекта `ExternalSecret`. Там есть список состояний (conditions), главное из них `Ready`: `True` значит «синхронизировано», `False` значит «не получилось», а рядом причина (`reason`): `SecretSynced` или `SecretSyncedError`. Команда `kubectl get externalsecret` показывает это в колонках `STATUS` и `READY`, а подробный текст ошибки ищи в событиях: `kubectl describe externalsecret <имя>`, блок `Events` в конце.

Вот как выглядит связка, когда всё в порядке:

```text
$ kubectl get externalsecret,secret -n notes
NAME                                          STORETYPE            STORE           REFRESH INTERVAL   STATUS         READY   LAST SYNC
externalsecret.external-secrets.io/notes-db   ClusterSecretStore   vault-backend   1h                 SecretSynced   True    3m

NAME              TYPE     DATA   AGE
secret/notes-db   Opaque   2      3m
```

`ExternalSecret` описывает, что взять из Vault, а `Secret notes-db` он создал сам, и приложение видит только его.

> **Главное:** `Ready True` значит «Secret собран», а причину отказа ищут в событиях `describe`.
{: .key}

> **Проверь понимание:** `READY True`, а приложение отвечает `password authentication failed`. Где искать?

<details markdown="1">
<summary>Ответ</summary>

В согласованности Secret и базы: в Vault и Secret пароль уже новый, а в самой PostgreSQL остался старый. Статус ESO этого не видит, как и того, перезапущены ли поды.

</details>

### Что лежит в git и что нет: граница безопасности

Главный выигрыш схемы в том, что в репозитории нет пароля. Вот граница:

| В git (безопасно) | Не в git (остаётся в Vault и кластере) |
|---|---|
| `ExternalSecret`: имя Secret, путь `notes/db` | значение пароля |
| имя `ClusterSecretStore` и роль `notes` | JWT и токены Vault |
| шаблон сборки строки подключения | сама собранная строка с паролем |
| адрес Vault | доли ключа и root-токен |

Посторонний, прочитавший репозиторий, узнает, что приложение берёт `password` из `notes/db`, но без доступа к кластеру и Vault воспользоваться этим нечем. Ротация из-за такого коммита не нужна, и при смене пароля в git не меняется ни строчки. Путь и имя роли всё же не выкладывай публично: они не секрет, но показывают, как у тебя всё устроено.

> **Главное:** в git лежит описание «откуда взять», а значения остаются в Vault и кластере.
{: .key}

### Secret в etcd: насколько это плохо

Копия пароля лежит в Kubernetes Secret, то есть в etcd, базе кластера. Это главный довод против ESO, и вот что он значит.

- **Кто может прочитать.** Тот, у кого в RBAC есть `get` на Secret в этом namespace. Круг должен быть маленьким: разработчикам обычно нужны поды и логи, а не пароли.
- **Что в etcd.** По умолчанию значения там не зашифрованы. Шифрование на диске включают через `EncryptionConfiguration` (ключ можно вынести в KMS), в управляемых облаках оно бывает включено. В учебном kind его нет.
- **Что даёт Vault поверх.** Аудит доступа к оригиналу, историю версий, ротацию в одном месте и отзыв доступа ESO одной командой. Зато приложение не зависит от Vault каждую минуту.

Если хранить секрет в etcd нельзя вообще, берут другие способы:

| Способ | Что делает | Плюсы | Минусы |
|---|---|---|---|
| External Secrets Operator (ESO) | копирует значения из Vault в обычный Secret | приложение не меняется, работает `env` с `secretKeyRef`; поды стартуют, даже если Vault недоступен | секрет лежит в etcd как любой Secret |
| Vault Agent Injector | добавляет в под дополнительный контейнер (sidecar), который кладёт секрет файлом в память пода | секрет не попадает в etcd, есть динамические секреты | без Vault под не стартует, лишний контейнер в каждом поде |
| Vault CSI-провайдер | монтирует секрет как том через стандартный драйвер CSI (Container Storage Interface) | тоже без etcd | нужны специальные драйвер и провайдер |

Есть и четвёртый вариант: Vault Secrets Operator (VSO) от самой HashiCorp. Он тоже оператор и тоже создаёт Secret из Vault, но работает только с Vault, а ESO умеет и другие хранилища.

> **Главное:** Secret в etcd это base64 без шифрования по умолчанию, защищают его RBAC и шифрование etcd.
{: .key}

### Кто может ссылаться на ClusterSecretStore

`ClusterSecretStore` виден из любого namespace, значит, попросить у него секрет может любой, кто создаёт `ExternalSecret`. Первая преграда это политика роли в Vault: только `secret/data/notes/*`. Вторая в самом ESO: поле `spec.conditions` задаёт, из каких namespace на хранилище можно ссылаться:

```yaml
spec:
  conditions:
    - namespaces:
        - notes
```

С таким условием `ExternalSecret` из другого namespace получит отказ. Разным командам дают свои `SecretStore` и свои роли Vault. Политику «на всякий случай» не расширяют: это тот же минимум прав из [урока 9.1](01-secrets-problem-vault.md).

> **Главное:** любой, кто может создать `ExternalSecret`, получит всё, что разрешает роль, поэтому политику держат узкой.
{: .key}

### Как под берёт значение из Secret: переменная или файл

> **Прикинь сам:** Secret обновили в 11:00, а под стартовал в 10:00. Какое значение увидит процесс через переменную окружения в 11:30?
{: .predict}

Прежнее: переменные задаются при старте контейнера. Новое значение получит только новый под.

Программа про Kubernetes не знает, она читает переменные окружения или файлы. Переменная это записка, которую водитель прочитал, выезжая из гаража: переписать её можно, но он уже едет. Файл это табло в диспетчерской: оно обновляется, только на него надо поглядывать.

Способы подключить Secret к поду ([урок 5.6](../05-kubernetes/06-config-secrets.md)):

1. **Переменные окружения** (`env` берёт отдельные поля, `envFrom` все разом). Значения попадают в процесс один раз, при старте контейнера.
2. **Файл в томе** (`volumeMounts`): каждое поле Secret это файл, например `/etc/notes/password`. Kubernetes обновляет такие файлы сам (примерно за минуту), но программа должна их перечитать.

«Заметки» берут `DATABASE_URL` из Secret `notes-db` переменной. Поэтому после обновления Secret нужен новый под.

> **Главное:** переменные окружения фиксируются при старте, а файл в томе Kubernetes обновляет сам.
{: .key}

### Ротация: обновилось в Vault, что дальше

Новый пароль должен пройти четыре места (Vault, Secret, под, база), а значит, три перехода, и у каждого своя задержка.

```mermaid
flowchart LR
    %% look data: V S DB | app: P | warn: DB
    V["Vault<br>новое значение записано"] -->|"1. не позже refreshInterval"| S["Secret в кластере<br>ESO перечитал"]
    S -->|"2. только после перезапуска пода"| P["Под<br>переменные env"]
    P -->|"3. меняется отдельно: ALTER USER"| DB[("База данных<br>пароль пользователя")]
```

1. **Vault → Secret.** ESO перечитывает Vault раз в `refreshInterval`, ускорить можно аннотацией `force-sync`.
2. **Secret → под.** Переменные окружения обновятся только после перезапуска: `kubectl rollout restart deployment/notes` (Deployment по очереди заменит поды новыми) или сторож вроде Reloader, который делает это сам. В курсе перезапускаем руками.
3. **Пароль в самой базе.** Пароль пользователя `notes` записан внутри PostgreSQL при первой инициализации тома ([урок 5.5](../05-kubernetes/05-storage-statefulset-postgres.md)), и изменение Secret его **не меняет**. На стенде меняем командой `ALTER USER` (SQL: «измени пользователя») внутри пода базы.

Между `ALTER USER` и перезапуском есть окно: база уже ждёт новый пароль, а поды ещё ходят со старым и получают `password authentication failed`. Окно убирают двумя пользователями базы, которых меняют по очереди. Ещё сильнее динамические секреты: там Vault сам выдаёт временного пользователя.

> **Главное:** ротация это четыре места и три перехода, и ESO обновляет только Secret.
{: .key}

### Что происходит при недоступном Vault

Vault упал или запечатан. Уже созданный Secret остаётся на месте, поэтому поды работают, и новые тоже стартуют. Страдает только синхронизация: `ExternalSecret` получает `SecretSyncedError`. У Injector (из таблицы выше) новый под в такой ситуации не стартует. Исключение для ESO: на чистом кластере Secret ещё ни разу не создавался, и под упадёт с `CreateContainerConfigError`.

Отказ тихий: сервис работает, а ротация давно не проходит. Поэтому нужен алерт на статус. ESO отдаёт метрику `externalsecret_status_condition`, правило для Prometheus Operator:

{% raw %}
```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: external-secrets
  namespace: monitoring
  labels: {release: kps}
spec:
  groups:
    - name: external-secrets
      rules:
        - alert: ExternalSecretNotReady
          # Ready=False минимум 15 минут: синхронизация не проходит, ротация стоит
          expr: externalsecret_status_condition{condition="Ready",status="False"} == 1
          for: 15m
          labels:
            severity: warning
          annotations:
            summary: "ExternalSecret {{ $labels.name }} в {{ $labels.namespace }} не синхронизируется"
```
{% endraw %}

`for: 15m` отсекает короткие сбои, например перезапуск Vault.

> **Главное:** при недоступном Vault Secret остаётся и поды живут, но ротация молча останавливается.
{: .key}

### Где это встретится дальше

- В [уроке 9.3](03-gitops-flux.md) `ExternalSecret` будет лежать в git, а Flux применит его сам.
- В [уроке 9.5](05-cnpg.md) пароль базы будет управляться той же схемой.

## Практика

Ожидается стенд после урока 9.1: кластер `kind-notes`, Vault распечатан (unseal) в namespace `vault`, `secret/notes/db` заполнен, релиз `notes` стоит в namespace `notes`, Secret `notes-db` создан вручную ([5.6](../05-kubernetes/06-config-secrets.md)). Проверь исходное состояние:

```bash
kubectl config use-context kind-notes
kubectl -n vault get pods
kubectl -n notes get secret notes-db
```

```text
NAME      READY   STATUS    RESTARTS   AGE
vault-0   1/1     Running   0          2d
NAME       TYPE     DATA   AGE
notes-db   Opaque   2      6d
```

**Как читать вывод:** `1/1` у `vault-0` значит, что Vault распечатан и готов; `Opaque` это обычный тип Secret «произвольные данные»; `DATA 2` число ключей внутри (у тебя может отличаться, возраст тоже). Если `vault-0` показывает `0/1`, Vault запечатан: распечатай его командами из 9.1 (`scripts/seed-vault.sh` идемпотентный, можно запускать повторно).

Дальше нам несколько раз понадобится команда `vault` с root-токеном. Объявим для неё функцию `vroot`. Токен идёт в под через стандартный ввод, а не аргументом: так он не попадает в историю shell, в `ps` и в журнал API-сервера (как и в `seed-vault.sh` из 9.1). Функция живёт только в этом окне терминала, в новом окне объяви её заново:

```bash
vroot() {
  jq -r .root_token ~/.notes-secrets/vault-init.json | kubectl -n vault exec -i vault-0 -- \
    sh -c 'IFS= read -r VAULT_TOKEN; export VAULT_TOKEN; exec vault "$@"' sh "$@"
}
```

На стенде root-токен лежит в файле только для учёбы. В проде его отзывают после начальной настройки и работают токеном с узкой политикой.

### Задание 1. Установить External Secrets Operator

**Цель:** поставить ESO v2.11.0 через Helm и убедиться, что появились его CRD и поды.

**Предскажи:** сколько подов появится в namespace `external-secrets` и какие ресурсы (`kubectl api-resources`) с группой `external-secrets.io` добавятся?

<details markdown="1">
<summary>Ответ</summary>

Три пода: сам контроллер, `cert-controller` (управляет сертификатом вебхука) и `webhook` (проверяет ресурсы при создании). Появятся CRD `externalsecrets`, `secretstores`, `clustersecretstores` и другие.

</details>

**Разбор команд.**

- `helm repo add external-secrets <url>` добавляет каталог чартов под коротким именем, `helm repo update` обновляет его список.
- `helm install <релиз> <репозиторий>/<чарт> --version 2.11.0`: установить чарт, версию закрепляем явно, чтобы у всех было одно и то же. `--namespace external-secrets --create-namespace` ставит в отдельный namespace, создав его. `--wait --timeout 3m` ждёт, пока поды станут готовыми, но не дольше трёх минут.
- `kubectl api-resources --api-group=external-secrets.io -o name | head -5`: список типов объектов из группы ESO (те самые CRD), `-o name` только имена, `head -5` первые пять.

**Шаги:**

1. Добавь репозиторий чартов и установи версию 2.11.0:

```bash
helm repo add external-secrets https://charts.external-secrets.io
helm repo update
helm install external-secrets external-secrets/external-secrets \
  --version 2.11.0 \
  --namespace external-secrets --create-namespace \
  --wait --timeout 3m
```

2. Проверь поды и CRD:

```bash
kubectl -n external-secrets get pods
kubectl api-resources --api-group=external-secrets.io -o name | head -5
```

**Что должно получиться** (имена подов и возраст у тебя другие; порядок и состав CRD зависят от версии):

```text
NAME                                                READY   STATUS    RESTARTS   AGE
external-secrets-6c8f9d7b5-kq2xw                    1/1     Running   0          58s
external-secrets-cert-controller-7d9c4f6b8-p4tzn    1/1     Running   0          58s
external-secrets-webhook-5b7f8c9d64-m9vh2           1/1     Running   0          58s
clusterexternalsecrets.external-secrets.io
clusterpushsecrets.external-secrets.io
clustersecretstores.external-secrets.io
externalsecrets.external-secrets.io
pushsecrets.external-secrets.io
```

**Как читать вывод:** три пода `1/1 Running`: контроллер (делает работу), `cert-controller` (выпускает сертификат для вебхука) и `webhook` (проверяет ресурсы при создании, `ExternalSecret` с ошибкой в описании он отклонит сразу). Строки `имя.группа` это CRD: часть до первой точки это вид ресурса, остальное группа.

**Объясни себе:**
- Зачем оператору отдельный вебхук и что случится с созданием `ExternalSecret`, если под вебхука не запущен?
- Почему CRD ставятся вместе с оператором, а не вместе с приложением?

**Типичные ошибки:**
- `Error: INSTALLATION FAILED: cannot reuse a name that is still in use`: релиз `external-secrets` уже есть, посмотри `helm list -A` и используй `helm upgrade`.
- `Internal error occurred: failed calling webhook "validate.externalsecret.external-secrets.io"`: под вебхука ещё не готов, подожди `Running 1/1` и повтори `kubectl apply`.
- `Error: no cached repo found`: не выполнен `helm repo update`.

> Под ESO не стартует или висит? Смотри `kubectl -n external-secrets describe pod <имя>` (события внизу) и `kubectl -n external-secrets logs deploy/external-secrets`.

### Задание 2. Подключить Vault: ClusterSecretStore

Манифесты подключения можно взять из образцов. Проследи цепочку от ServiceAccount через роль Vault и политику до пути секрета, а затем от ExternalSecret до Secret приложения. Не нужно знать реализацию оператора: нужно по статусам и значениям проверить эту цепочку, включая опыт с ротацией.

**Цель:** описать подключение к Vault с входом по Kubernetes auth и добиться статуса `Ready`.

**Предскажи:** какие три вещи в Vault должны существовать, чтобы вход прошёл? Подсказка: вспомни 9.1.

<details markdown="1">
<summary>Ответ</summary>

Включённый метод `auth/kubernetes`, роль `notes`, привязанная к SA `notes` в namespace `notes`, и политика `notes-read` на роли. Всё это создал `scripts/seed-vault.sh`. Кроме Vault нужен сам SA `notes` в кластере.

</details>

**Разбор команд.**

- `vroot read auth/kubernetes/role/notes` печатает настройки роли; `vroot` запускает `vault` внутри пода с root-токеном (функция из начала практики). Токен лежит в `~/.notes-secrets/`, `jq -r .root_token` достаёт его из JSON.
- `kubectl create serviceaccount notes --dry-run=client -o yaml | kubectl apply -f -`: `--dry-run=client -o yaml` не создаёт SA, а печатает манифест, `kubectl apply -f -` применяет его из стандартного ввода. Такая пара безопасна при повторе: `apply` создаст SA, если его нет, и ничего не сломает, если он есть (в отличие от простого `create`, который во второй раз упал бы).

**Шаги:**

1. Проверь роль в Vault:

```bash
vroot read auth/kubernetes/role/notes
```

2. Убедись, что ServiceAccount существует (создай, если нет; команда идемпотентна):

```bash
kubectl -n notes create serviceaccount notes --dry-run=client -o yaml | kubectl apply -f -
```

3. Перейди в репозиторий, создай каталог (`mkdir -p k8s/platform`) и файл `k8s/platform/clustersecretstore.yaml`:

```bash
cd ~/notes && mkdir -p k8s/platform
```

```yaml
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore
metadata:
  name: vault-backend
spec:
  provider:
    vault:
      # Адрес Vault внутри кластера (сервис из урока 9.1)
      server: "http://vault.vault.svc:8200"
      # Движок kv-v2 смонтирован в secret/
      path: "secret"
      version: "v2"
      auth:
        kubernetes:
          # Путь, под которым включён метод kubernetes
          mountPath: "kubernetes"
          role: "notes"
          # ESO запросит токен именно для этого SA
          serviceAccountRef:
            name: notes
            namespace: notes
```

Построчно: `provider.vault` выбирает тип хранилища; `server` это адрес сервиса Vault в кластере (`имя.namespace.svc`, порт 8200); `path` и `version` говорят, что движок смонтирован на `secret/` и это KV v2 (поэтому в `ExternalSecret` пишут только `notes/db`); `auth.kubernetes` описывает вход: метод включён на пути `kubernetes`, роль `notes`, а токен ESO запросит для SA `notes` из namespace `notes`. Ни пароля, ни токена Vault в файле нет.

> **Для прода:** адрес `http://...` годится только на стенде. В проде Vault отвечает по https, а ESO должен доверять его сертификату. В `provider.vault` добавляют три строки: `server: "https://vault.vault.svc:8200"` и блок `caProvider` с полями `type: ConfigMap`, `name: vault-ca`, `key: ca.crt` (и `namespace: external-secrets`, откуда читать ConfigMap). Другой путь: шифрование между подами берёт на себя service mesh (mTLS).

4. Примени и проверь статус:

```bash
kubectl apply -f k8s/platform/clustersecretstore.yaml
kubectl get clustersecretstore vault-backend
```

**Что должно получиться:**

```text
Key                              Value
---                              -----
alias_name_source                serviceaccount_uid
bound_service_account_names      [notes]
bound_service_account_namespaces [notes]
token_policies                   [notes-read]
token_ttl                        1h
```

```text
NAME            AGE   STATUS   CAPABILITIES   READY
vault-backend   6s    Valid    ReadWrite      True
```

**Как читать вывод:** первая таблица это отрывок настроек роли (у тебя строк больше): `bound_service_account_names` и `..._namespaces` это та самая пара «имя + namespace», `token_policies` политики токена, `token_ttl` срок токена. Вторая: `STATUS Valid` и `READY True` значат, что ESO вошёл в Vault. `CAPABILITIES ReadWrite` это то, что ESO мог бы делать в принципе, читать он будет только то, что разрешает политика.

**Объясни себе:**
- Почему `bound_service_account_namespaces` нужно ограничивать конкретным namespace, а не `*`?
- Почему в `ClusterSecretStore` нет ни пароля, ни токена Vault?

**Типичные ошибки:**
- `no matches for kind "ClusterSecretStore" in version "external-secrets.io/v1"`: CRD не установлены (задание 1) или установлена старая версия ESO.
- `STATUS InvalidProviderConfig`, в событии `unable to log in with Kubernetes auth: ... Errors: * invalid role name "notes"`: в Vault нет роли, перезапусти `scripts/seed-vault.sh`.
- `Vault is sealed`: распечатай Vault (урок 9.1).

> Не понял, почему ClusterSecretStore не готов? Вставь в нейросеть вывод `kubectl describe clustersecretstore vault-backend` и спроси, какой слой отказа это: вход или права. Сверь с таблицей отказов в теории.
{: .ai}

### Задание 3. Ротация: как обновление доходит до Secret

**Цель:** на демонстрационном секрете увидеть `refreshInterval` и то, что под сам не обновляется. Боевой пароль базы пока не трогаем.

**Предскажи:** ты меняешь значение в Vault. Через сколько Secret обновится при `refreshInterval: 1m` и изменится ли значение в уже запущенном поде?

<details markdown="1">
<summary>Ответ</summary>

Secret обновится не позже чем через минуту. Переменная окружения в запущенном поде не изменится до его перезапуска (см. вопрос в теории). Если Secret смонтирован файлом (volume), файл обновится сам примерно за минуту, но приложение должно перечитать его.

</details>

**Разбор команд.**

- `vault kv put secret/notes/demo token=first`: записать демо-секрет (для root-токена путь пишут с `secret/` в начале, здесь нет отдельного `-mount`).
- `kubectl apply -f - <<'YAML' ... YAML`: применить манифест, который тут же пишем в стандартный ввод (heredoc; кавычки вокруг `YAML` отключают подстановки shell).
- `kubectl -n notes get secret demo -o jsonpath='{.data.token}' | base64 -d; echo`: `jsonpath` достаёт одно поле, значения в Secret закодированы base64, `base64 -d` раскодирует, `echo` добавляет перевод строки.
- `sleep 70` ждёт чуть больше `refreshInterval` в минуту.

**Шаги:**

1. Положи демо-секрет и создай `ExternalSecret`:

```bash
vroot kv put secret/notes/demo token=first

kubectl apply -f - <<'YAML'
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: demo
  namespace: notes
spec:
  refreshInterval: 1m
  secretStoreRef:
    name: vault-backend
    kind: ClusterSecretStore
  target:
    name: demo
  dataFrom:
    - extract:
        key: notes/demo
YAML
```

2. Проверь синхронизацию и значение. Потом запусти маленький под, который берёт `token` из этого Secret переменной окружения, и посмотри её значение (securityContext нужен, чтобы под прошёл правила безопасности namespace):

```bash
kubectl -n notes get externalsecret demo
kubectl -n notes get secret demo -o jsonpath='{.data.token}' | base64 -d; echo
kubectl -n notes apply -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: envdemo
spec:
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: c
      image: busybox:1.37
      command: ["sleep", "600"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
      env:
        - name: DEMO_TOKEN
          valueFrom:
            secretKeyRef:
              name: demo
              key: token
YAML
kubectl -n notes wait --for=condition=Ready pod/envdemo --timeout=60s
kubectl -n notes exec envdemo -- env | grep DEMO_TOKEN
```

3. Смени значение в Vault, подожди минуту и прочитай Secret снова:

```bash
vroot kv put secret/notes/demo token=second
sleep 70
kubectl -n notes get secret demo -o jsonpath='{.data.token}' | base64 -d; echo
kubectl -n notes exec envdemo -- env | grep DEMO_TOKEN
```

4. Убери демо за собой:

```bash
kubectl -n notes delete pod envdemo
kubectl -n notes delete externalsecret demo
vroot kv metadata delete secret/notes/demo
```

**Что должно получиться:**

```text
NAME   STORETYPE            STORE           REFRESH INTERVAL   STATUS         READY   LAST SYNC
demo   ClusterSecretStore   vault-backend   1m                 SecretSynced   True    8s
first
DEMO_TOKEN=first
second
DEMO_TOKEN=first
```

**Как читать вывод:** `SecretSynced True` значит, что ESO прочитал Vault и создал Secret. `LAST SYNC` это сколько прошло с последней успешной синхронизации; значение растёт до следующего `refreshInterval`. `first` это значение сразу после создания, `second` то, что появилось после минуты ожидания: ротация дошла до Secret без твоих действий. А вот `DEMO_TOKEN` в запущенном поде осталась `first` и после ротации: переменная окружения читается один раз при старте. Это та граница, о которой говорилось в теории. После шага 4 Secret `demo` тоже исчезает: им владел ESO (`Owner`).

**Объясни себе:**
- Как ускорить синхронизацию, не дожидаясь интервала? (Подсказка: `kubectl annotate externalsecret demo force-sync=$(date +%s) --overwrite`: `$(date +%s)` даёт число секунд, каждый раз новое, и новое значение аннотации заставляет ESO перечитать Vault.)
- Какой `refreshInterval` разумен для пароля базы и почему не `1s`?

**Типичные ошибки:**
- `Error from server (NotFound): secrets "demo" not found` сразу после `apply`: синхронизация ещё не прошла, подожди 5-10 секунд.
- `violates PodSecurity` при создании `envdemo`: namespace `notes` требует более строгих настроек пода, сверь `securityContext` с [уроком 5.12](../05-kubernetes/12-k8s-security.md).
- `error processing spec.dataFrom[0].extract, err: Secret does not exist` в событиях `kubectl describe externalsecret demo` (статус `SecretSyncedError`): в Vault нет пути `secret/notes/demo`, проверь шаг 1 (в `key` пишется `notes/demo` без `secret/` и без `data/`).

> Шаблон `target.template` легко написать неправильно. Попроси нейросеть объяснить каждую строку шаблона и проверь её ответ командой `kubectl get secret notes-db -o jsonpath=...` с `base64 -d`.
{: .ai}

### Задание 4. Шаг проекта: ExternalSecret в чарте, пароль из Vault

**Цель:** заменить ручной Secret `notes-db` на Secret от ESO и убрать пароль из git. Chart 0.4.0.

**Предскажи:** если применить `ExternalSecret notes-db`, пока ручной Secret с таким же именем существует, что скажет ESO? И почему нельзя просто взять новый пароль из Vault, не трогая PostgreSQL?

<details markdown="1">
<summary>Ответ</summary>

Скорее всего ESO ничего не скажет об ошибке: Secret без другого владельца он присвоит себе и целиком перезапишет значениями из Vault (`SecretSynced True`). Ошибка `secret is owned by another ExternalSecret` (причина `SecretOwnedByOther`) будет, только если Secret уже принадлежит другому `ExternalSecret`. Ручной Secret всё равно удаляют: так не остаётся сомнений, откуда значения. Про PostgreSQL: пароль пользователя `notes` записан в самой БД при инициализации тома ([5.5](../05-kubernetes/05-storage-statefulset-postgres.md)). Изменение Secret его не меняет, значит, пароль в БД надо привести в соответствие с Vault, иначе приложение получит `password authentication failed`.

</details>

**Разбор команд.**

- `sed -i 's/^version: .*/version: 0.4.0/' helm/notes/Chart.yaml`: заменить в файле строку, начинающуюся с `version:`, на `version: 0.4.0`. Флаг `-i` правит файл на месте (на macOS нужен `sed -i ''`).
- `helm lint helm/notes`: проверить чарт на очевидные ошибки. `helm template notes helm/notes --set ...` показать, какие манифесты получатся, ничего не применяя. `| sed -n '/^kind: ExternalSecret/,/^  dataFrom:/p'` напечатать только блок от строки `kind: ExternalSecret` до строки `  dataFrom:` (так в выводе нет `DATABASE_URL` из Deployment).
- `printf "ALTER USER notes PASSWORD '%s';\n" "$PW" | kubectl ... exec -i postgres-0 -- psql -U notes -d notes`: `printf` подставляет пароль в SQL-команду, `exec -i` передаёт её в `psql` (клиент PostgreSQL) внутри пода базы, `-U` пользователь, `-d` база. `unset PW` стирает переменную из памяти shell.
- `rollout restart` и `rollout status` перезапускают поды и ждут окончания ([урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)).
- `curl -s -o /dev/null -w '%{http_code}\n' ... --cacert <(...)`: `-s` тихо, `-o /dev/null` выбросить тело, `-w` напечатать только код ответа, `--cacert` доверять указанному сертификату, `<(...)` подставляет вывод команды как временный файл.

**Шаги:**

1. Добавь в `helm/notes/values.yaml` блок (значения по умолчанию, ESO выключен):

```yaml
existingSecret: notes-db

externalSecret:
  # Включает ExternalSecret вместо ручного Secret
  enabled: false
  store: vault-backend
  # Путь в kv-v2 без префикса secret/
  remoteKey: notes/db
```

Если ключ `existingSecret` уже есть в файле, второй раз его не добавляй.

2. Создай `helm/notes/templates/externalsecret.yaml`. Внутри шаблона живут два уровня двойных фигурных скобок: внешний для Helm, внутренний для ESO. Внутренний оборачивают в строковый литерал, чтобы Helm вывел его как есть:

{% raw %}
```yaml
{{- if .Values.externalSecret.enabled }}
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: {{ .Values.existingSecret }}
  labels:
    app.kubernetes.io/name: notes
spec:
  refreshInterval: 1h
  secretStoreRef:
    name: {{ .Values.externalSecret.store }}
    kind: ClusterSecretStore
  target:
    name: {{ .Values.existingSecret }}
    creationPolicy: Owner
    template:
      data:
        # Строка подключения для приложения (контракт 4.4)
        DATABASE_URL: 'postgresql://{{ "{{ .username }}" }}:{{ "{{ .password | urlquery }}" }}@db:5432/{{ "{{ .database }}" }}'
        # Тот же пароль нужен StatefulSet postgres (5.5)
        POSTGRES_PASSWORD: '{{ "{{ .password }}" }}'
  dataFrom:
    - extract:
        key: {{ .Values.externalSecret.remoteKey }}
{{- end }}
```
{% endraw %}

Разбор: первая строка `if .Values.externalSecret.enabled` включает весь манифест только когда флаг `true` (по умолчанию выключен, чарт работает как раньше). Двойные скобки Helm заменит значениями из `values.yaml`. Конструкция {% raw %}`{{ "..." }}`{% endraw %} выводит внутреннюю строку как есть. `creationPolicy: Owner` и `urlquery` разобраны в теории. Ключ `POSTGRES_PASSWORD` нужен базе: StatefulSet из [урока 5.5](../05-kubernetes/05-storage-statefulset-postgres.md) читает его из того же Secret.

3. Подними версию чарта и проверь рендер, ничего не применяя. Файл `-f helm/notes/values-dev.yaml` нужен в каждом `helm template` и `helm upgrade`: без него Helm берёт значения по умолчанию из `values.yaml`, и настройки окружения dev молча пропадут (при каждом обновлении!):

```bash
sed -i 's/^version: .*/version: 0.4.0/' helm/notes/Chart.yaml   # macOS: sed -i ''
helm lint helm/notes
helm template notes helm/notes -f helm/notes/values-dev.yaml --set externalSecret.enabled=true \
  | sed -n '/^kind: ExternalSecret/,/^  dataFrom:/p'
```

4. Приведи пароль в PostgreSQL в соответствие с Vault (Vault источник правды). Помни про окно: после `ALTER USER` база принимает только новый пароль, а запущенные поды ещё держат старый, пока ты не дойдёшь до перезапуска в шаге 6. На учебном стенде это нормально, в проде так не делают (см. «Ротацию» в теории: два пользователя по очереди):

```bash
PW=$(vroot kv get -field=password secret/notes/db)
printf "ALTER USER notes PASSWORD '%s';\n" "$PW" \
  | kubectl -n notes exec -i postgres-0 -- psql -U notes -d notes
unset PW
```

5. Удали ручной Secret и обнови релиз:

```bash
kubectl -n notes delete secret notes-db
helm upgrade notes helm/notes --namespace notes -f helm/notes/values-dev.yaml --set externalSecret.enabled=true
kubectl -n notes get externalsecret notes-db
```

6. Убедись, что приложение подхватило Secret. Поды пересоздаются, чтобы прочитать новое значение:

```bash
kubectl -n notes rollout restart deployment/notes
kubectl -n notes rollout status deployment/notes
curl -s -o /dev/null -w '%{http_code}\n' https://notes.lab/readyz --cacert <(kubectl -n notes get secret notes-tls -o jsonpath='{.data.tls\.crt}' | base64 -d)
```

7. Закрой хвосты в git: пароля нет в манифестах, а `.env` помечен как локальный:

```bash
grep -rnE '^kind: Secret$' k8s/ helm/ || echo "Secret-манифестов с паролем нет"
{ echo '# Только для локальной отладки в compose. На платформе пароль лежит в Vault (урок 9.2).'; cat .env.example; } > .env.example.new && mv .env.example.new .env.example
git add k8s/platform helm/notes .env.example
git commit -m "9.2: пароль БД из Vault через External Secrets Operator (chart 0.4.0)"
```

**Что должно получиться:**

{% raw %}
```text
kind: ExternalSecret
metadata:
  name: notes-db
  labels:
    app.kubernetes.io/name: notes
spec:
  refreshInterval: 1h
  secretStoreRef:
    name: vault-backend
    kind: ClusterSecretStore
  target:
    name: notes-db
    creationPolicy: Owner
    template:
      data:
        # Строка подключения для приложения (контракт 4.4)
        DATABASE_URL: 'postgresql://{{ .username }}:{{ .password | urlquery }}@db:5432/{{ .database }}'
        # Тот же пароль нужен StatefulSet postgres (5.5)
        POSTGRES_PASSWORD: '{{ .password }}'
  dataFrom:
```
{% endraw %}

```text
NAME       STORETYPE            STORE           REFRESH INTERVAL   STATUS         READY   LAST SYNC
notes-db   ClusterSecretStore   vault-backend   1h                 SecretSynced   True    5s
```

```text
deployment "notes" successfully rolled out
200
Secret-манифестов с паролем нет
```

**Как читать вывод:** показан весь ресурс `ExternalSecret`, вырезанный от `kind` до `dataFrom`. Строки со скобками нужны именно такими: значит, Helm не съел внутренний шаблон и ESO получит его целиком (если бы там стояли пустые значения или ошибка, экранирование неверное). `SecretSynced True` значит, что Secret собран из Vault. `rolled out` это перезапуск подов завершён, `200` значит, что приложение работает и достучалось до базы (проверка `/readyz`). Последняя строка значит, что в `k8s/` и `helm/` больше нет манифестов Secret с паролем.

**Объясни себе:**
- Почему у ключа `POSTGRES_PASSWORD` в шаблоне тот же пароль, что и в `DATABASE_URL`?
- Где теперь хранится пароль и кто из людей и систем может его прочитать? Сравни с ситуацией до урока.
- Что мешает удалить `.env` из compose совсем? Почему для платформы долг закрыт, а для локальной отладки остаётся пометка?

**Типичные ошибки:**
- После `helm upgrade` приложение получило не тот пароль: ручной Secret не был удалён, ESO перезаписал его значениями из Vault, а пароль в БД не приведён в соответствие (шаг 4). Сверь значение и повтори шаг 4. Если в `kubectl describe externalsecret notes-db` видно `secret is owned by another ExternalSecret`, в тот же Secret пишет другой `ExternalSecret`: оставь один. Ошибка Helm `invalid ownership metadata` здесь не при чём: она бывает, когда в манифестах релиза лежит объект с чужим владельцем.
- `FATAL: password authentication failed for user "notes"` в логах приложения: пропущен шаг 4, пароль в БД не совпал с Vault.
- `could not parse ... invalid port number in URL` или `invalid URL`: в пароле есть `/` или `+`, а шаблон без `| urlquery`.
- `error calling urlquery`/`function "urlqery" not defined`: опечатка в имени функции, ошибка видна в `kubectl describe externalsecret notes-db`.
- `helm template` ничего не выводит: забыл `--set externalSecret.enabled=true`, по умолчанию блок отключён.
- После `helm upgrade` пропали настройки dev (реплики, лимиты, домен): забыт `-f helm/notes/values-dev.yaml`.

## Сломай и почини

Скачай скрипт и запусти сценарий. Не читай его: причину нужно найти диагностикой. Понадобятся ESO и `ExternalSecret notes-db` из заданий 1 и 4.

```bash
curl -fsSL -o /tmp/break-9.2.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/9.2/break.sh
bash /tmp/break-9.2.sh 1      # или 2, 3; random выбирает случайно
```

Починка: `bash /tmp/break-9.2.sh fix`.

### Симптом

Что-то одно из списка (какое именно, тебе неизвестно):

1. `kubectl -n notes get externalsecret notes-db` показывает `SecretSyncedError`, Secret не обновляется.
2. После правки описания ESO по-прежнему не может войти в Vault, хотя роль и политика на месте.
3. Vault недоступен: ExternalSecret красный, но приложение отвечает.

### Гипотезы

- Роль в Vault не существует или названа иначе, чем в `ClusterSecretStore`.
- ServiceAccount из `ClusterSecretStore` не тот, что в `bound_service_account_*` роли: другое имя или другой namespace.
- Политика роли не разрешает чтение пути `secret/data/notes/*`.
- Vault запечатан, под не работает или Service без endpoints.
- Сломан сам оператор: поды `external-secrets` не запущены.

### Проверки

Иди от статуса к причине, не гадай:

```bash
kubectl -n notes describe externalsecret notes-db | tail -15
kubectl describe clustersecretstore vault-backend | tail -10
kubectl -n external-secrets logs deploy/external-secrets --tail=20
kubectl -n vault get pods,endpoints
```

Сообщение из `describe` содержит текст ответа Vault, и по нему сразу видно слой: `400 invalid role name` (роли нет), 403 на `auth/kubernetes/login` (имя или namespace SA не из роли, либо плохой JWT), 403 на `secret/data/...` (политика), `connection refused` или `no such host` (сеть и сам Vault), `Vault is sealed` (печать).

### Исправление

<details markdown="1">
<summary>Разбор трёх сценариев</summary>

**1. `permission denied` / `invalid role name "notes"`.** Сообщение вида `Code: 400. Errors: * invalid role name "notes"` говорит: роли нет или в `ClusterSecretStore` другое имя. Сверь `role` в хранилище с `vault list auth/kubernetes/role`. Если роли нет, запусти `scripts/seed-vault.sh`. Ответ `Code: 403 ... permission denied` уже после успешного входа означает, что политика роли не покрывает путь: проверь `vault policy read notes-read`, путь должен быть `secret/data/notes/*` (у kv-v2 в пути политики есть `data/`).

**2. SA не в том namespace.** Сообщение `service account name not authorized` или `namespace not authorized` при существующей роли. Сравни `serviceAccountRef` в хранилище с `bound_service_account_names` и `bound_service_account_namespaces` в роли. Исправь `serviceAccountRef` (или привязку роли) и примени. ExternalSecret перечитает хранилище сам, ускорить можно аннотацией `force-sync`.

**3. Vault недоступен.** В сообщении `dial tcp ...: connect: connection refused` или `Vault is sealed`. Проверь `kubectl -n vault get pods,endpoints`: под не запущен, Vault запечатан (unseal по 9.1) или Service без endpoints. Приложение при этом работает: Secret уже создан и остаётся в кластере. Симптом опасен тем, что о проблеме ты узнаешь только по алерту на статус ExternalSecret, а не по падению сервиса, и при первом деплое на чистом кластере под без Secret не стартует.

Общий вывод: у ESO нет «магии», вся диагностика в `kubectl describe externalsecret` и логах контроллера. Читай текст ошибки Vault целиком.

</details>

## ИИ в помощь

Нейросеть хорошо читает статусы и события ESO, но путает версии API (`v1beta1` и `v1`) и пути KV. Общие правила: [ИИ-помощник](../../load-tester/ai.md). Настоящие значения секретов в запрос не вставляй: заменяй их на `CHANGE_ME`.

**Задача:** разобрать статус ExternalSecret.

```text
Вот вывод `kubectl describe externalsecret notes-db -n notes`:
<вставь блок Status и Events>.
Объясни, на каком слое отказ (вход или права или путь), и дай три проверки от самой вероятной.
```
{: .wrap}

**Проверь ответ:** выполни проверки и сверь с таблицей отказов в теории. Типичная ошибка: совет расширить политику до `secret/*` или выдать root-токен, хотя достаточно поправить имя роли или путь без `data`.

**Задача:** составить шаблон Secret.

```text
В Vault по пути `notes/db` лежат поля `username`, `password`, `database`. Напиши `target.template` для ESO, который соберёт `DATABASE_URL` вида `postgresql://user:pass@db:5432/name` с безопасной вставкой пароля.
```
{: .wrap}

**Проверь ответ:** проверь, что пароль идёт через `urlquery`, а скобки не конфликтуют с Helm: в чарте шаблон нужно оборачивать в `raw`. Нейросети часто забывают про оба.

**Задача:** прикинуть нагрузку на Vault.

```text
У меня <N> ExternalSecret и интервал <значение>. Сколько запросов в час получит Vault и какой интервал разумен для рабочей системы?
```
{: .wrap}

**Проверь ответ:** пересчитай сам: число секретов × число обходов в час. Типичная ошибка: нейросеть берёт общую цифру из статей, а не твои значения.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| External Secrets Operator (ESO) | программа в кластере, копирующая секреты из внешнего хранилища в Kubernetes Secret |
| оператор (operator) | контроллер плюс его CRD, поставляемые вместе |
| контроллер (controller) | программа-цикл, сверяющая описанное с реальным и исправляющая разницу |
| reconcile (сверка) | один проход цикла контроллера |
| CRD | регистрация нового вида объектов в Kubernetes |
| ClusterSecretStore / SecretStore | описание подключения к хранилищу (на весь кластер или на один namespace) |
| ExternalSecret | заявка «возьми этот секрет из хранилища и собери из него Secret» |
| refreshInterval | как часто ESO перечитывает хранилище |
| creationPolicy: Owner | ESO владеет созданным Secret и удаляет его вместе с ExternalSecret |
| ServiceAccount (SA) | учётная запись программы внутри кластера |
| JWT | подписанный токен, в котором записано, кто его выдал и кому |
| TokenReview | запрос к API-серверу «этот токен настоящий?» |
| Kubernetes auth | вход в Vault по токену ServiceAccount без пароля |
| роль Vault | правило «этот SA получает такие политики на такой срок» |
| Vault Agent Injector | добавляет в под sidecar, кладущий секрет в файл; альтернатива ESO |
| sidecar | дополнительный контейнер в поде рядом с основным |
| urlquery | функция шаблона, заменяющая спецсимволы на %-коды для URL |
| аутентификация / авторизация | Подтвердить, кто ты / проверить, что тебе можно |
| conditions (состояния) | Список в `status` объекта: `Ready`, причина `SecretSynced` или `SecretSyncedError` |
| envFrom / volume | Два способа отдать Secret поду: переменными при старте или файлами, которые обновляются |
| force-sync | Аннотация на `ExternalSecret`, которая просит ESO перечитать Vault немедленно |
| Reloader | контроллер, перезапускающий поды при изменении Secret |
| etcd | база данных кластера, где Kubernetes хранит все объекты, в том числе Secret |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- External Secrets Operator: v2.11.0 (Helm-чарт 2.11.0), Vault v2.1.1 (чарт HashiCorp, standalone), PostgreSQL 18: версии из курса, кластер в этой редакции не запускался, вывод `kubectl` и `vault` сверен по документации и предыдущей редакции.
- Helm: v4.3.0, kind: v0.33.0, kubectl: 1.37.1, Kubernetes: 1.36.4: версии стенда курса, не перепроверялись.
- Шаблон `externalsecret.yaml`: разбор экранирования скобок сделан по правилам Helm, `helm template` не прогонялся.
- `break.sh`: проверен `shellcheck` и чтением, на кластере не запускался.

## Итог урока: ты умеешь

- [ ] умею объяснить, как ESO доставляет секрет из Vault в Kubernetes Secret
- [ ] умею объяснить, что такое оператор и CRD
- [ ] умею установить ESO конкретной версии через Helm и проверить CRD и поды
- [ ] умею описать `ClusterSecretStore` с Kubernetes auth и добиться `Ready`
- [ ] умею собрать `ExternalSecret` с шаблоном `DATABASE_URL` и экранировать его внутри Helm-шаблона
- [ ] умею мигрировать ручной Secret на ESO, не сломав пароль в БД
- [ ] умею читать причину `SecretSyncedError` и отличать роль, привязку SA, политику и недоступность Vault
- [ ] умею объяснить, что происходит с приложением при недоступном Vault и почему после ротации нужен перезапуск

**Дальше:** [Урок 9.3: GitOps: Flux разворачивает «Заметки» из git](03-gitops-flux.md)
