---
layout: lesson
title: "Безопасность кластера: RBAC, NetworkPolicy, PSS"
topic: 5
lesson: "5.12"
time: "3.5 ч"
---

## Зачем это нужно

Kubernetes из коробки открыт изнутри. Дыр три (под это запущенный контейнер приложения, [урок 5.2](02-pods-deployments.md)):

- **Любой под ходит к любому.** Сеть плоская, как офис без внутренних дверей.
- **Под работает от root.** Это администратор внутри контейнера: он меняет любые файлы и ставит любые программы.
- **Токен лежит в файловой системе.** По нему можно обращаться к API кластера (это «приёмная», через которую проходят все команды управления), и прочитать его может любой процесс в поде.

**Уязвимость** это ошибка в программе, которой можно воспользоваться для атаки. Одна уязвимость в приложении открывает атакующему все три дыры сразу. Об этом спрашивают на аудитах и после инцидентов: «почему из пода фронтенда достучались до базы».

```mermaid
flowchart LR
    %% look bad: A | app: F O | data: B
    A["Атакующий<br>нашёл дыру во фронтенде"] --> F["Под frontend"]
    F -->|"свободно ходит"| B["Под с базой<br>postgres"]
    F -->|"свободно ходит"| O["Другие поды"]
```

Закрывают это три понятия:

- **RBAC** (Role-Based Access Control, доступ по ролям): кто и что может делать через API кластера;
- **NetworkPolicy**: кто с кем может разговаривать по сети;
- **Pod Security Standards** (PSS) и **securityContext**: с какими привилегиями вообще разрешено запускать под.

Шаги проекта в этом уроке:

- namespace `notes` получает уровень PSS `restricted`;
- чарт `helm/notes` версии 0.2.0 запускает приложение от uid 10001 с read-only файловой системой;
- у приложения появляется свой **ServiceAccount** (учётная запись программы в кластере, а не человека) без токена;
- в `k8s/base/70-netpol-default-deny.yaml` появляется запрет всего трафика по умолчанию, а в чарте политика для самого приложения.

## Что нужно знать

- [Урок 1.3: пользователи и права](../01-linux/03-users-permissions.md): uid (числовой номер пользователя) и gid (группы), права на файлы. Без них непонятны `runAsUser` и `fsGroup`.
- [Урок 4.2: Dockerfile](../04-docker/02-dockerfile.md): пользователь 10001 в образе «Заметок».
- [Урок 4.8: безопасность образов](../04-docker/08-image-security.md): идея минимальных привилегий контейнера.
- [Урок 5.2: Pod и Deployment](02-pods-deployments.md): структура манифеста пода, метки (labels).
- [Урок 5.3: Service и DNS](03-services-dns.md): DNS кластера (CoreDNS это «телефонная книга» кластера в namespace `kube-system`: по имени `db` она подсказывает адрес пода; порт 53 это стандартный порт DNS): без неё имена не разрешатся.
- [Урок 5.4: Ingress и Gateway API](04-ingress-gateway.md): откуда приходит трафик в `notes`. Ingress (входная точка: «ворота», через которые внешний трафик попадает внутрь кластера) у нас реализован через Gateway API: прокси Envoy в namespace `envoy-gateway-system`.
- [Урок 5.5: PostgreSQL и StatefulSet](05-storage-statefulset-postgres.md): база `postgres`, метка `app.kubernetes.io/name: postgres`.
- [Урок 5.6: ConfigMap и Secret](06-config-secrets.md): Secret это всего лишь base64 (способ записи, а не шифрование), поэтому доступ к нему надо ограничивать.
- [Урок 5.8: Job и CronJob](08-jobs-cronjob-daemonset.md): бэкап `pg-backup`, который тоже придётся подправить.
- [Урок 5.9: Helm](09-helm.md): чарт `helm/notes`, который мы дополняем.
- [Урок 5.10: Kustomize](10-kustomize.md): overlay `k8s/overlays/dev`, через него применяем файлы из `k8s/base/`.

## Картина целиком

Три слоя отвечают на разные вопросы.

- **RBAC:** что этому субъекту разрешено делать через API (читать поды, создавать Deployment, читать Secret).
- **NetworkPolicy:** какие поды могут подключаться к каким. По умолчанию разрешено всё, а политика оставляет только нужное.
- **Pod Security Standards:** три готовых набора требований, от «можно всё» до «максимально строго». Они проверяются при создании пода.
- **securityContext:** блок в манифесте самого пода: от какого пользователя запускать и что ему запрещено. PSS проверяет, что эти настройки выставлены.

```mermaid
flowchart TD
    %% look net: NET NP
    subgraph API["запрос к API кластера"]
        A1["1. Кто ты?<br>аутентификация: kubectl, контроллеры, код в поде"] --> A2["2. Тебе можно?<br>RBAC"] --> A3["3. Объект допустим?<br>Pod Security"]
    end
    A3 --> POD["Под создан с ограничениями<br>securityContext: не root, ФС read-only, нет лишних прав"]
    NET["Трафик между подами<br>curl из пода в под"] --> NP["NetworkPolicy<br>какие соединения разрешены: ingress, egress"]
```

## Теория

### Зачем защищать то, что «внутри»: модель угроз и защита в глубину

Из коробки Kubernetes это забор без внутренних замков: кто внутри кластера, тот почти всё может. А внутри оказываются не только свои: хватит уязвимости в библиотеке или ошибки в коде.

Выполнение чужих команд через дыру в приложении называют **RCE** (Remote Code Execution, удалённое выполнение кода). Вот как выглядит осмотр взломанного пода без защиты (иллюстрация, формат примерный). `kubectl exec` запускает команду внутри пода, `id` показывает, кто ты, `nc -zv` проверяет, открыт ли порт:

```text
$ kubectl exec <под> -n notes -- id
uid=0(root) gid=0(root) groups=0(root)

$ kubectl exec <под> -n notes -- ls /var/run/secrets/kubernetes.io/serviceaccount
ca.crt  namespace  token

$ kubectl exec <под> -n notes -- nc -zv db 5432
db (10.244.2.7:5432) open
```

Цепочка атакующего на «Заметках» без защиты:

```text
1. В приложении нашли дыру, атакующий выполняет команды в поде notes.
2. Под работает от root -> он может менять файлы, ставить утилиты.
3. В поде лежит токен ServiceAccount -> с ним можно ходить в API кластера.
4. Сеть плоская -> из пода notes можно открыть соединение с любым другим подом.
5. Итог: читает Secret с паролем БД, подключается к базе напрямую,
   запускает свой под с майнером.
```

**Защита в глубину** (defense in depth) значит, что **каждый шаг упирается в отдельную преграду**, а не в один замок. За всеми слоями стоит принцип **наименьших привилегий** (least privilege): процессу и человеку дают ровно то, что нужно для работы, не «на всякий случай».

> **Проверь понимание:** почему файрвол на входе в кластер не заменяет эти слои?

<details markdown="1">
<summary>Ответ</summary>

Файрвол останавливает внешних. Атака через уязвимость приложения начинается уже внутри пода, и дальше ей мешают только слои самого кластера: RBAC и отсутствие токена, NetworkPolicy, securityContext с PSS.

</details>

> **Главное:** защита в глубину ставит на каждый шаг атаки свою преграду, а принцип наименьших привилегий даёт каждому ровно то, что нужно.
{: .key}

### Путь запроса к API: три проверки подряд

Любое действие с кластером (`kubectl apply`, создание пода контроллером, чтение секрета из пода) это запрос к **API-серверу** (kube-apiserver), единственной «двери» в управление. Прежде чем что-то изменить, запрос проходит три проверки:

```mermaid
flowchart TD
    %% look bad: X1 X2 X3 | ok: E
    R["Запрос на под X<br>создать в namespace notes от имени viewer"] --> A1["1. Аутентификация<br>кто ты? сертификат, токен, OIDC: ServiceAccount viewer"]
    A1 -->|"нет ответа: 401 Unauthorized"| X1["Отказ"]
    A1 --> A2["2. Авторизация (RBAC)<br>можно ли? «viewer может create pods?»"]
    A2 -->|"нет права: 403 Forbidden"| X2["Отказ"]
    A2 --> A3["3. Допуск (admission)<br>а сам объект подходит по правилам?"]
    A3 -->|"нарушает Pod Security"| X3["Отказ<br>Forbidden ... violates PodSecurity"]
    A3 --> E["Объект сохранён<br>в etcd (базе кластера)"]
```

- **Аутентификация** (authentication, «кто ты»): для людей это сертификат или вход через внешний сервис (OIDC), для программ в кластере токен ServiceAccount.
- **Авторизация** (authorization, «что тебе можно»): проверяет права, в этом уроке это RBAC.
- **Допуск** (admission control): смотрит на сам объект. Даже с правом создавать поды под с опасными настройками могут отвергнуть, здесь работает Pod Security Admission.

`401` значит «не знаю, кто ты», `403 Forbidden` значит «знаю, но тебе нельзя». NetworkPolicy в этой цепочке не участвует: она работает не с API, а с трафиком между подами.

> **Прикинь сам:** у тебя права администратора, но под с `privileged: true` не создаётся. Какая проверка сработала?
{: .predict}

Третья, допуск: RBAC пропустил, а сам объект нарушает профиль Pod Security этого namespace.

> **Главное:** порядок такой: аутентификация (`401`), авторизация RBAC (`403`), допуск; NetworkPolicy в этой цепочке не участвует.
{: .key}

### RBAC: кто что может делать с API

**RBAC** отвечает на один вопрос: «может ли **субъект** (subject) выполнить **глагол** (verb) над **ресурсом** (resource)». Например: может ли ServiceAccount `viewer` (субъект) прочитать (`get`) поды (ресурс). Написать «запрети» в RBAC нельзя: разрешено только перечисленное.

Объектов четыре: два описывают, **что разрешено**, два, **кому выдано**.

| Объект | Что это | Пример |
|---|---|---|
| **Role** | список разрешений в **одном** namespace | «читать поды в `notes`» |
| **ClusterRole** | список разрешений на весь кластер (или для ресурсов вне namespace, как узлы) | «читать узлы» |
| **RoleBinding** | выдаёт роль субъекту в одном namespace | «ServiceAccount `viewer` получает роль в `notes`» |
| **ClusterRoleBinding** | выдаёт роль субъекту на весь кластер | «получает роль во всех namespace» |

**Субъект** бывает трёх видов: пользователь (User), группа (Group) и **ServiceAccount** (SA, «учётка» для программы внутри пода). Пользователей и группы Kubernetes сам не хранит, их подтверждает внешний источник (сертификат, OIDC). ServiceAccount это настоящий объект кластера, он принадлежит namespace.

**Как выглядит Role.** Вот что создаёт команда `kubectl create role pod-reader --verb=get,list,watch --resource=pods,pods/log`, записанное в YAML:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader      # имя роли
  namespace: notes      # роль действует только здесь
rules:
  - apiGroups: [""]     # "" это основная группа API (поды, сервисы, секреты)
    resources: [pods, pods/log]     # какие ресурсы (pods/log это логи пода)
    verbs: [get, list, watch]       # какие действия разрешены
```

- `apiGroups`: раздел API. Пустая строка это основной раздел (поды, сервисы, Secret, ConfigMap), деплойменты живут в `apps`, роли в `rbac.authorization.k8s.io`.
- `resources`: с чем работать. «Подресурсы» пода `pods/log` (логи) и `pods/exec` (заход внутрь) выдаются отдельно от `pods`.
- `verbs`: что делать. `get` (прочитать один объект), `list` (получить список), `watch` (следить за изменениями), `create`, `update`, `patch`, `delete`.

`list` и `get` разные: если выдать только `get`, то `kubectl get pods` откажет, а `kubectl get pod имя` сработает.

**RoleBinding** соединяет роль с субъектом:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: viewer-pod-reader
  namespace: notes
roleRef:                       # какую роль выдаём
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
subjects:                      # кому выдаём
  - kind: ServiceAccount
    name: viewer
    namespace: notes
```

Проверяют права командой `kubectl auth can-i list pods --as=system:serviceaccount:notes:viewer -n notes`: может ли этот субъект получить список подов в `notes`. `--as` значит «представь, что запрос отправил он», а имя SA пишется как `system:serviceaccount:<namespace>:<имя>`. Ответ `yes` или `no`; все права разом покажет `kubectl auth can-i --list` с тем же `--as`.

Права **складываются**: с двумя ролями субъект может всё из обеих. Поэтому опасны `ClusterRoleBinding` на встроенную роль `cluster-admin` (полный доступ) и звёздочка `*` в `verbs` или `resources`.

Есть и права, которые выглядят безобидно, но ведут к полному доступу:

- `create` на `pods`: можно запустить под с любым образом и смонтировать в него чужие Secret (если PSS не мешает);
- `create` на `pods/exec`: можно зайти в любой под и забрать его токен и переменные окружения;
- `get` или `list` на `secrets`: чтение всех паролей namespace (подробнее ниже);
- `escalate`, `bind` и `impersonate`: можно выдать себе больше прав или действовать от чужого имени;
- `create` на `rolebindings`: можно самому привязать себе любую роль.

ClusterRole можно привязать и обычным RoleBinding, тогда она действует только в его namespace. Это частый приём: одна общая роль, много привязок.

> **Прикинь сам:** у SA есть RoleBinding на роль `pod-reader` в namespace `dev`. Может ли он читать поды в `prod`?
{: .predict}

Нет: RoleBinding действует только в своём namespace. В `prod` нужен отдельный RoleBinding, а ClusterRoleBinding дал бы права везде.

> **Проверь понимание:** разработчику нужно читать логи подов в `notes`, но не пароли. Какие ресурсы и глаголы ты выдашь и как проверишь результат?

<details markdown="1">
<summary>Ответ</summary>

Роль в `notes` с ресурсами `pods` и `pods/log` и глаголами `get`, `list`, `watch`, без `secrets` и без `*`. Проверка: `kubectl auth can-i get secrets --as=... -n notes` должна ответить `no`, а `kubectl auth can-i --list` покажет полный набор прав.

</details>

> **Главное:** RBAC отвечает «может ли субъект выполнить глагол над ресурсом»; Role и ClusterRole описывают права, RoleBinding и ClusterRoleBinding выдают их, а запретов нет, только разрешения.
{: .key}

### ServiceAccount и токен в поде

Программе в поде тоже бывает нужно API кластера: например, оператору, чтобы создавать поды. Для этого у каждого пода есть **ServiceAccount**; если не указать свой, берётся `default` этого namespace.

Чтобы программа могла доказать, что она этот SA, в под **автоматически монтируется токен** (длинная строка-пропуск) в каталог `/var/run/secrets/kubernetes.io/serviceaccount/`. Любой процесс в контейнере, включая чужой, может прочитать его и ходить в API с правами этого SA.

«Заметки» ходят в PostgreSQL, а не в API, так что токен им только лишний ключ, который могут украсть. Он отключается полем `automountServiceAccountToken: false` (на SA или на поде). И SA у «Заметок» будет свой: `default` общий для всех подов namespace, выдавать ему права опасно.

> **Главное:** без своего SA под получает `default`, а токен монтируется автоматически в `/var/run/secrets/kubernetes.io/serviceaccount/`; ненужный токен отключают.
{: .key}

### Что процесс может в контейнере: root, capabilities, seccomp

- **root** это пользователь с uid 0, которому разрешено почти всё (урок [1.3](../01-linux/03-users-permissions.md)). Контейнер работает от него, если образ не задал другого. Это тот же uid 0, что и на хосте, только запертый в контейнере с урезанными правами, и при побеге атакующий получает root на узле. Отделить их можно user namespaces (`hostUsers: false`), но по умолчанию этого нет. Поэтому приложение запускают от обычного пользователя, например uid 10001.
- **Linux capabilities** (возможности): права root, разложенные на кусочки, например `NET_ADMIN` для сетевых настроек. Обычному приложению они не нужны, их убирают все: `drop: [ALL]`.
- **Повышение привилегий** (privilege escalation): получить больше прав, чем у родителя, например запустив программу с битом setuid (работает от имени владельца, обычно root). Запрещает `allowPrivilegeEscalation: false`.
- **seccomp** (secure computing): фильтр системных вызовов, то есть обращений программы к ядру. `RuntimeDefault` включает стандартный список запретов рантайма контейнеров.
- **read-only файловая система**: корень контейнера доступен только для чтения, и атакующий не подменит код приложения.

Всё это задаётся полем **securityContext**. На уровне пода пишут общее для контейнеров (`runAsUser`, `runAsNonRoot`, `fsGroup`, `seccompProfile`), на уровне контейнера `readOnlyRootFilesystem`, `allowPrivilegeEscalation`, `capabilities`.

- `runAsNonRoot: true` и `runAsUser: 10001`: процесс не root, uid тот же, что в образе (урок 4.2). `runAsNonRoot` это страховка: Kubernetes не запустит контейнер, если он всё же от root.
- `fsGroup`: группа смонтированных томов, чтобы процесс мог в них писать (нужно Postgres).
- `readOnlyRootFilesystem: true`: куда приложению всё же надо писать, монтируют `emptyDir` (временный каталог, живущий, пока жив под), например в `/tmp`. Данные «Заметок» лежат в PostgreSQL, поэтому их корень можно закрыть.

> **Главное:** защищённый контейнер запускают не от root, с `allowPrivilegeEscalation: false`, `drop: [ALL]`, `seccompProfile: RuntimeDefault`; read-only корень профиль `restricted` не требует, но мы добавляем его сами.
{: .key}

### Pod Security Standards: три профиля и режимы проверки

`securityContext` в манифесте можно забыть. Чтобы под без защитных настроек вообще не создавался, есть **Pod Security Standards** (PSS): три готовых профиля требований.

| Профиль | Что разрешает |
|---|---|
| `privileged` | всё, без ограничений (нужен системным компонентам вроде сетевого плагина) |
| `baseline` | запрещает заведомо опасное: `privileged: true` (контейнер с правами хоста), `hostNetwork`, `hostPath` (доступ к файлам узла), лишние capabilities |
| `restricted` | требует лучших практик: не root, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault` |

Применяет профили встроенный контроллер допуска **Pod Security Admission** (PSA): та самая «третья проверка» из схемы выше. Включается он **меткой на namespace** в одном из трёх режимов:

- `enforce`: под, нарушающий профиль, не создаётся (жёсткий запрет);
- `warn`: под создаётся, но `kubectl` печатает предупреждение;
- `audit`: нарушение записывается в журнал аудита API-сервера, пользователь ничего не видит.

Метка выглядит так: `pod-security.kubernetes.io/enforce: restricted`, где `enforce` это режим, а `restricted` профиль. Рядом можно закрепить версию правил: `pod-security.kubernetes.io/enforce-version: v1.36` (как в kind из урока 5.1). Без неё действует `latest`, и после обновления кластера требования могут измениться.

Важная деталь: PSA проверяет только **создание и изменение** подов. Уже работающие поды не убиваются. Проблема вскроется при следующем создании пода (рестарт, выкатка, эвакуация узла). Отсюда безопасная последовательность для живого namespace:

1. Включить `warn` и `audit`, ничего не ломая.
2. Посмотреть предупреждения, исправить манифесты (Deployment, StatefulSet, CronJob, всё, что создаёт поды).
3. Только после этого включить `enforce`.

Пример. Postgres из урока 5.5 запущен от root, ты включаешь `enforce: restricted`. Сразу ничего не случится: под работает. Ночью узел перезагрузят, StatefulSet попробует пересоздать под, допуск ответит `violates PodSecurity "restricted:latest"`, и база не поднимется.

Не путай PSS с устаревшей PodSecurityPolicy (её убрали в Kubernetes 1.25). И PSS не заменяет `securityContext`, а проверяет, что он написан.

> **Проверь понимание:** в чём разница между `warn` и `audit` и в каком порядке включать режимы на живом namespace?

<details markdown="1">
<summary>Ответ</summary>

`warn` показывает предупреждение тому, кто применяет манифест (`kubectl` печатает его сразу), а `audit` пишет нарушение в журнал аудита API-сервера, пользователь ничего не видит. На живом namespace сначала `warn` и `audit`, потом исправление манифестов, и только в конце `enforce`.

</details>

> **Главное:** профили `privileged`, `baseline`, `restricted` включаются меткой на namespace в режиме `enforce`, `warn` или `audit`; включай `warn` и `audit`, потом `enforce`.
{: .key}

### NetworkPolicy: сетевой фаервол между подами

По умолчанию каждый под может открыть соединение с любым другим, в любом namespace (урок [5.3](03-services-dns.md)). **NetworkPolicy** описывает, какой трафик разрешён к подам (`ingress`, входящий) и от подов (`egress`, исходящий).

```mermaid
flowchart LR
    %% look bad: B #6 | ok: C
    subgraph B["без политик (плоская сеть): все со всеми"]
        F1["frontend"] --- N1["notes"] --- P1["postgres"]
        F1 --- P1
        L1["любой под"] --- N1
        L1 --- P1
    end
    subgraph C["с default deny и разрешениями: только нужные стрелки"]
        F2["frontend"] --x|"нельзя"| N2["notes"]
        G2["gateway"] --> N2 --> P2["postgres"]
    end
```

В политике три части: **кого защищаем** (`podSelector`, отбор подов по меткам), **в какую сторону** (`policyTypes`) и **что разрешено** (списки `ingress` и `egress`).

- Поды, не выбранные ни одной политикой, открыты для всего трафика. Пустой `podSelector: {}` выбирает **все** поды namespace.
- Выбранному политикой `Ingress` поду разрешено **только перечисленное**. С `Egress` то же самое.
- Разрешения **складываются**. Запретов внутри политики нет: «запрет» это отсутствие разрешения.
- Источники и цели задают через `podSelector` (метки подов), `namespaceSelector` (метки namespace) или `ipBlock` (диапазон адресов).

Стандартный приём **default deny**: политика с `podSelector: {}`, `policyTypes: [Ingress, Egress]` и без единого правила запрещает всё, а потом добавляют явные разрешения.

**Не забудь DNS.** После запрета egress под не разрешит даже имя `db`: запрос к CoreDNS (DNS-сервер кластера в `kube-system`, порт 53, UDP и TCP) тоже блокируется. Признак: по IP работает, по имени нет.

Политики применяет не API-сервер, а **сетевой плагин** (CNI, Container Network Interface: компонент, который создаёт сеть между подами). Если он их не поддерживает, манифест примется без ошибок и ничего не изменится. Поэтому политику проверяют тестом: запретил и убедился, что трафик пропал.

Заблокированный пакет молча отбрасывается. Клиент видит не «connection refused», а **таймаут**, этим NetworkPolicy и отличается от закрытого порта.

Пример на «Заметках»: в Postgres пускаем только поды с метками `notes` и `pg-backup`.

```yaml
spec:
  podSelector:                      # кого защищаем: поды postgres
    matchLabels:
      app.kubernetes.io/name: postgres
  policyTypes: [Ingress]            # регулируем входящий трафик
  ingress:
    - from:
        - podSelector:              # откуда пускаем: поды с такими метками
            matchExpressions:
              - {key: app.kubernetes.io/name, operator: In, values: [notes, pg-backup]}
      ports:
        - {protocol: TCP, port: 5432}   # и только на этот порт
```

Читается так: «поды с меткой `postgres` принимают входящие только на порт 5432 и только от подов, у которых `app.kubernetes.io/name` равна `notes` или `pg-backup`». Под `nettest` без такой метки упрётся в таймаут.

> **Главное:** политика выбирает поды, а разрешения складываются; после default deny не забудь разрешить DNS, а работает политика только при поддержке сетевого плагина.
{: .key}

### Метки и селекторы: как политика находит «свои» поды

Имена и адреса подов случайны и меняются (`notes-7d9f8-x2k4p`), поэтому политика отбирает поды по **меткам** (label: пара «ключ: значение», например `app.kubernetes.io/name: notes`). Условие отбора называют **селектором** (selector):

- `matchLabels`: метка равна такому-то значению;
- `matchExpressions` с оператором `In`: значение входит в список;
- пустой `{}`: подходят все.

Те же метки используют Service и Deployment, поэтому у подов «Заметок» она одна на весь курс. Но это не проверка личности: кто может создавать поды, тот поставит на свой любую метку. Метки защищают от случайных соединений, а не от такого взломщика.

> **Прикинь сам:** в политике `matchLabels: app.kubernetes.io/name: notes`, а у подов значение метки `notes-app`. Что произойдёт?
{: .predict}

Политика не выберет ни одного пода, и ошибки не будет: защита просто не работает. То же случится, если поменять метку в шаблоне пода и забыть про политику. Проверяй `kubectl -n notes get pods --show-labels`.

> **Главное:** метка это пара «ключ: значение», селектор отбирает по меткам (`matchLabels`, `matchExpressions`, пустой `{}`), а привязка идёт к меткам, а не к именам.
{: .key}

### Какой слой остановил: быстрая диагностика

Слои ломают работу по-разному, и без привычки их различать можно полчаса чинить не то.

Определяй слой по тексту ошибки и по тому, когда она появилась:

| Что видишь | Какой слой | Где смотреть |
|---|---|---|
| `Error from server (Forbidden): ... cannot list resource "pods"` | RBAC (авторизация) | `kubectl auth can-i ... --as=...`, Role и RoleBinding |
| `Forbidden: violates PodSecurity "restricted:latest"` при создании пода или в events ReplicaSet | Допуск (Pod Security) | `kubectl describe replicaset`, метки namespace, `securityContext` |
| Таймаут (`curl` висит, код выхода 28) при том, что приложение живое | NetworkPolicy | `kubectl get networkpolicy`, метки подов и политик |
| `Read-only file system` в логе приложения | `readOnlyRootFilesystem` (securityContext) | куда пишет приложение, нужен `emptyDir` |
| `Unauthorized` (401) | Аутентификация | kubeconfig, срок токена |

Например, после выкатки чарта 0.2.0 `rollout status` ждёт, а новых подов нет. В `kubectl -n notes describe replicaset -l app.kubernetes.io/name=notes` строка `violates PodSecurity`: сработал допуск, и править RBAC или сеть бесполезно.

> **Прикинь сам:** запрос из соседнего пода висит 3 секунды и обрывается кодом 28, в логах приложения пусто. Какой слой подозреваешь первым?
{: .predict}

NetworkPolicy: пакеты отброшены до приложения. Проверь `kubectl get networkpolicy` и совпадение меток.

> **Главное:** `Forbidden ... cannot list` это RBAC, `violates PodSecurity` допуск, таймаут NetworkPolicy, `Read-only file system` securityContext, `401` аутентификация.
{: .key}

### Secret и RBAC: почему «читать секреты» опаснее, чем кажется

Secret это base64, а не шифрование (урок 5.6), поэтому защищает его только то, кто имеет право читать. Шифрование в etcd включается отдельно и RBAC не заменяет.

Право `list` на `secrets` звучит безобидно, но в списке значения тоже видны, то есть это **все** пароли namespace. Так же работает `watch`. Если добавить `secrets` в `resources` роли `viewer` из задания 1, то `kubectl auth can-i get secrets --as=system:serviceaccount:notes:viewer -n notes` ответит `yes`, и этот SA прочитает пароль базы из `notes-db`. Поэтому ресурсы в ролях перечисляют явно, без `*`.

> **Прикинь сам:** почему `list` на `secrets` опасен, хотя `get` никто не давал?
{: .predict}

`list` возвращает объекты целиком со значениями: пароли получаешь, даже не зная имён.

> **Главное:** Secret защищён не форматом, а RBAC: ресурсы в ролях перечисляй явно, без `*`, а право `list` на `secrets` равно праву читать все пароли namespace.
{: .key}

### Namespace как граница: что она ограничивает, а что нет

Namespace ([урок 5.2](02-pods-deployments.md)) это «комната» внутри кластера. Но стены в ней не для всего:

- **RBAC:** `Role` и `RoleBinding` действуют только в своём namespace. На весь кластер нужны `ClusterRole` и `ClusterRoleBinding`.
- **Pod Security:** метка на namespace действует на поды внутри него, в соседнем свои правила.
- **NetworkPolicy:** выбирает только поды своего namespace, но разрешать может и трафик из других (`namespaceSelector`).
- **Сеть без политик:** границы нет. Под из `default` открывает `notes.notes.svc:8080`, как в уроке 5.3.

Поэтому в задании 3 тест делается из `default`: так видно, что политика действительно закрыла доступ.

> **Главное:** namespace ограничивает права RBAC, действует как область метки Pod Security, но сеть не изолирует: это делает только NetworkPolicy.
{: .key}

### Все слои вместе: разбор одной атаки

Вернёмся к пяти шагам атаки:

| Шаг атакующего | Что мешает в защищённой «Заметки» |
|---|---|
| 1. Выполнить команды в поде через дыру | Дыру не закрывает ни один из слоёв: её закрывают обновления и код |
| 2. Поменять файлы, поставить утилиты | `readOnlyRootFilesystem` и запуск не от root: писать некуда, прав нет |
| 3. Взять токен и ходить в API | `automountServiceAccountToken: false`: токена в поде нет |
| 4. Открыть соединение с другим подом | NetworkPolicy: из пода `notes` можно только в базу на 5432 |
| 5. Запустить свой под с майнером | Без токена не обратиться к API, а с токеном PSS `restricted` отклонит под с лишними привилегиями |

Без токена запрос к API идёт как анонимный и получает `403` (`401` было бы при отключённой анонимной аутентификации). Атакующему остаётся только доступ к базе с правами приложения, то есть то, что приложение делает и так.

> **Главное:** слои закрывают разные шаги цепочки, поэтому нужны все; защита в глубину делает взлом дорогим и заметным, но не невозможным.
{: .key}

### Чего эти три слоя не решают

- Secret в etcd по умолчанию лежит открыто, шифрование включается отдельно (тема 9).
- Уязвимости в образе слои не исправляют: образ сканируют до выкладки (например, Trivy), закрепляют по digest (`image@sha256:...`) и берут из доверенного реестра (урок [4.8](../04-docker/08-image-security.md)).
- Какой образ запускать и откуда, они не проверяют. Такие правила (только свой реестр, запрет тега `latest`, обязательные лимиты) пишут политиками допуска в Kyverno или Gatekeeper, в курсе мы их не разбираем.
- NetworkPolicy не шифрует трафик, а только решает, кто может подключиться. Для шифрования нужен TLS или сервисная сетка.

> **Главное:** слои не исправляют уязвимости образов, не шифруют Secret в etcd и не шифруют трафик: у каждой из этих проблем свои инструменты.
{: .key}

## Практика

Кластер kind `notes` из урока 5.1 запущен, контекст `kind-notes`, релиз `notes` из [урока 5.9](09-helm.md) работает в namespace `notes`, чарт `helm/notes` версии 0.1.1 (после урока 5.11). Версии Kubernetes и kind не закреплены курсом жёстко, проверь актуальные значения на страницах проектов.

### Задание 1. RBAC: выдай минимум и проверь

**Цель:** создать ServiceAccount, выдать ему право только читать поды в `notes` и проверить границы командой `can-i`.

**Предскажи:**

1. Сможет ли новый SA сразу после создания читать поды?
2. После выдачи роли `get pods`, сможет ли он читать секреты и удалять поды?

<details markdown="1">
<summary>Ответ</summary>

1. Нет, у нового SA нет прав кроме базовых (discovery). 2. Читать поды сможет, секреты и удаление нет: RBAC разрешает только перечисленное.

</details>

**Шаги:**

1. Создай SA, Role и RoleBinding. Разбор: `create serviceaccount viewer` создаёт учётку; `create role pod-reader --verb=... --resource=...` создаёт роль (`--verb` перечисляет глаголы, `--resource` ресурсы через запятую); `create rolebinding` привязывает роль к субъекту: `--role` какую роль, `--serviceaccount=notes:viewer` какого SA в формате `<namespace>:<имя>`. Флаг `-n notes` задаёт namespace, `\` в конце строки переносит команду:

```bash
# ServiceAccount для «наблюдателя»
kubectl -n notes create serviceaccount viewer

# Роль: только чтение подов и их логов
kubectl -n notes create role pod-reader \
  --verb=get,list,watch --resource=pods,pods/log

# Привязка роли к SA
kubectl -n notes create rolebinding viewer-pod-reader \
  --role=pod-reader --serviceaccount=notes:viewer
```

2. Проверь права до и после границы. `SA=...` записывает полное имя субъекта в переменную оболочки, `$SA` подставляет её, `--as` говорит «выполни проверку от имени этого субъекта»:

```bash
SA=system:serviceaccount:notes:viewer
kubectl -n notes auth can-i list pods --as=$SA
kubectl -n notes auth can-i get secrets --as=$SA
kubectl -n notes auth can-i delete pods --as=$SA
kubectl -n default auth can-i list pods --as=$SA
```

**Что должно получиться:**

```text
yes
no
no
no
```

Выводы команд к кластеру в этом уроке даны в «примерном формате»: кластер при подготовке урока не запускался, ориентируйся на смысл строк, а не на буквальное совпадение.

**Как читать вывод:** каждая команда даёт один ответ. Первая `yes`: право выдано. Вторая и третья `no`: роль не перечисляет `secrets` и глагол `delete`. Четвёртая `no`: RoleBinding действует только в `notes`, а проверка идёт в `default`.

**Объясни себе:**

- Почему четвёртая проверка (`default`) вернула `no`, хотя роль выдана?
- Почему для `pods/log` в роли отдельная запись ресурса?
- Что опаснее: `get secrets` на весь namespace или `delete pods`? Почему?

**Типичные ошибки:**

- `Error from server (Forbidden): pods is forbidden: User "..." cannot list resource "pods"`: нет привязки или она в другом namespace: проверь `kubectl -n notes get rolebinding`.
- `error: serviceaccount must be <namespace>:<name>`: в `--serviceaccount` забыт namespace: пиши `notes:viewer`.
- `auth can-i` даёт `yes` для всего: ты запустил его от своего админа без `--as`.

### Задание 2. Pod Security: warn, потом enforce

**Цель:** увидеть, что `restricted` требует от пода, и не сломать работающий namespace.

**Предскажи:** ты включаешь `warn: restricted` на `notes` с работающим релизом. Что напечатает kubectl и что случится с подами?

<details markdown="1">
<summary>Ответ</summary>

kubectl напечатает предупреждения `would violate PodSecurity "restricted:latest"` со списком нарушенных полей. Поды продолжат работать: `warn` ничего не блокирует.

</details>

**Шаги:**

1. Включи `warn` и `audit` (не блокирующие режимы). `kubectl label namespace notes ключ=значение` ставит метки на namespace, `--overwrite` разрешает заменить уже существующую:

```bash
kubectl label namespace notes \
  pod-security.kubernetes.io/warn=restricted \
  pod-security.kubernetes.io/audit=restricted --overwrite
```

2. Проверь предупреждения без изменения кластера. `--dry-run=server` отправляет запрос на сервер, проходит настоящую проверку допуска, но объект не сохраняется. `kubectl patch` меняет объект частично: `-p` задаёт изменение, здесь это безобидная аннотация в шаблоне пода. Патч нужен только для проверки: из-за `--dry-run=server` ничего не сохранится (у `kubectl rollout restart` флага `--dry-run` нет, поэтому берём `patch`):

```bash
kubectl -n notes patch deployment notes --dry-run=server -p '{"spec":{"template":{"metadata":{"annotations":{"check":"psa"}}}}}'
```

Вывод заканчивается строкой `deployment.apps/notes patched (server dry run)`, а перед ней идёт `Warning: would violate PodSecurity ...`. Предупреждение появится, пока в шаблоне пода нет `securityContext` (до задания 4). Если ты уже добавил `securityContext`, предупреждения не будет: шаг 3 всё равно покажет полный список.

3. Попробуй создать заведомо плохой под, чтобы увидеть полный список нарушений. `kubectl run bad --image=nginx:1.29` создаёт одиночный под, `--restart=Never` значит «не перезапускай»:

```bash
kubectl -n notes run bad --image=nginx:1.29 --restart=Never --dry-run=server
```

**Что должно получиться:**

```text
Warning: would violate PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "bad" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "bad" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "bad" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "bad" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
pod/bad created (server dry run)
```

**Как читать вывод:**

- `Warning: would violate ...` это предупреждение (не ошибка): «нарушил бы профиль `restricted`».
- После двоеточия четыре пункта, по одному на нарушенное требование: `allowPrivilegeEscalation`, `capabilities.drop`, `runAsNonRoot`, `seccompProfile`. В скобках написано, какое именно поле и куда добавить.
- `pod/bad created (server dry run)`: под «создался» только понарошку (dry run), потому что режим `warn` не блокирует.

**Объясни себе:**

- Почему под `bad` создался, несмотря на нарушения?
- Что в выводе подсказывает, какие четыре поля надо добавить?
- Какие поды в `notes` (приложение, Postgres, CronJob) придётся править до `enforce`?

**Типичные ошибки:**

- `Error from server (Forbidden): ... violates PodSecurity "restricted:latest"`: у тебя уже стоит `enforce`, а под не соответствует: добавь недостающие поля или временно верни `warn`.
- `error: unknown flag: --dry-run`: эта подкоманда kubectl не умеет dry-run (так отвечает `rollout restart`). Используй `patch`, `apply` или `run` с `--dry-run=server`.

### Задание 3. NetworkPolicy: default deny и проверка, что CNI её выполняет

**Цель:** убедиться, что политики в твоём kind реально работают, и запретить весь трафик в `notes`, кроме нужного.

**Предскажи:** в namespace `notes` применена политика `default-deny` (ingress и egress для всех подов). Ответит ли приложение на `curl` из тестового пода? Разрешит ли тестовый под из `default` имя `db.notes.svc`?

<details markdown="1">
<summary>Ответ</summary>

На `curl` нет: входящий трафик к подам `notes` закрыт `default-deny`, `curl` завершится по таймауту (`000`, код 28). Имя разрешится: тестовый под живёт в `default`, где политик нет, а CoreDNS в `kube-system` политиками `notes` не закрыт. DNS пропал бы у подов внутри `notes`, если бы в namespace не было `allow-dns`.

</details>

**Перед шагами** посмотри, какой сетевой плагин стоит в кластере: `kubectl -n kube-system get pods -o name | grep -E 'kindnet|calico|cilium'`. Если видишь `kindnet`, проверка `curl` после применения политики покажет, выполняет ли он политики; если `calico` или `cilium`, выполняет точно.

**Шаги:**

1. Создай тестовый под вне `notes` (в `default` политик нет) и убедись, что связь есть. Разбор: `--command -- sleep 3600` запускает в поде команду `sleep 3600` (спать час), чтобы под не завершился; `wait --for=condition=Ready` ждёт готовности; `exec nettest -- curl ...` выполняет команду внутри пода; в `curl` `-s` без прогресс-бара, `-m 3` не дольше 3 секунд, `-o /dev/null` выбросить тело ответа, `-w '%{http_code}\n'` напечатать только код ответа:

```bash
kubectl -n default run nettest --image=curlimages/curl:8.14.1 --restart=Never \
  --command -- sleep 3600
kubectl -n default wait --for=condition=Ready pod/nettest --timeout=60s
kubectl -n default exec nettest -- curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://notes.notes.svc:8080/healthz
```

2. Файл `k8s/base/70-netpol-default-deny.yaml`: запрет всего плюс минимум разрешений (DNS, приложение и бэкап к базе, в базу только они):

```yaml
# Запрещаем весь входящий и исходящий трафик в namespace notes
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: notes
spec:
  podSelector: {}                   # пустой селектор: все поды namespace
  policyTypes: [Ingress, Egress]    # ни одного правила: не разрешено ничего
---
# Разрешаем всем подам ходить в DNS кластера
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
  namespace: notes
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:        # куда: в namespace с такой меткой (kube-system, там CoreDNS)
            matchLabels:
              kubernetes.io/metadata.name: kube-system
      ports:
        - {protocol: UDP, port: 53}   # DNS чаще идёт по UDP,
        - {protocol: TCP, port: 53}   # а длинные ответы по TCP
---
# В Postgres пускаем только приложение и бэкап (входящий)
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-db-from-app
  namespace: notes
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: postgres
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchExpressions:
              - {key: app.kubernetes.io/name, operator: In, values: [notes, pg-backup]}
      ports:
        - {protocol: TCP, port: 5432}
---
# Бэкапу разрешаем исходящие соединения только к Postgres
# (политику для самого приложения отдаём чарту в задании 4)
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-backup-to-db
  namespace: notes
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: pg-backup
  policyTypes: [Egress]
  egress:
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: postgres
      ports:
        - {protocol: TCP, port: 5432}
```

Обрати внимание: нужны обе стороны. Чтобы клиент поговорил с базой, ему нужно разрешение на **исходящее**, а базе на **входящее** (`allow-db-from-app`). Для бэкапа исходящее разрешает `allow-backup-to-db`, для приложения его даст политика чарта в задании 4. Поэтому здесь в `base` только то, что не зависит от чарта, и пересечений между `base` и чартом нет: до выката чарта приложение ходить в базу не сможет. Метки `app.kubernetes.io/name: notes` и `app.kubernetes.io/name: postgres` заданы в уроках 5.3 и 5.5, для `pg-backup` метку мы добавим в задании 4. Если у тебя метки другие, подставь свои.

3. Применяй и проверь снова:

```bash
kubectl apply -f k8s/base/70-netpol-default-deny.yaml
kubectl -n default exec nettest -- curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://notes.notes.svc:8080/healthz
```

**Что должно получиться:** до политики код `200`, после таймаут:

```text
200
000
command terminated with exit code 28
```

**Как читать вывод:**

- `200`: приложение ответило (до политики).
- `000`: `curl` не получил ответа вовсе, поэтому код HTTP «нулевой».
- `command terminated with exit code 28`: `kubectl exec` сообщает, что `curl` завершился с кодом 28, это его код «превышено время ожидания» (тот самый `-m 3`). Не `Connection refused`, а именно тишина: пакеты отброшены.

Пока действует `default-deny`, входящий трафик к «Заметкам» закрыт для всех, включая Gateway: сайт `notes.lab` на время задания перестанет отвечать. В задании 4 чарт вернёт нужные проходы.

Эта проверка и есть главный результат задания: она показывает, режет ли твой кластер трафик по политике. Если и после политики пришло `200`, сначала проверь, что политика применилась (`kubectl -n notes get networkpolicy`), что она в namespace `notes` и что метки подов совпадают. Если всё совпадает, значит сетевой плагин не выполняет NetworkPolicy. CNI (Container Network Interface) это сетевой плагин кластера: он даёт подам адреса и применяет политики. Стандартный плагин kind, kindnet, в новых версиях kind политики выполняет, но я это не проверял на твоей версии: поэтому в задании есть проверка `curl` до и после политики. Её результат важнее моих слов.

Запасной путь на случай, если плагин политики не выполняет (для опытных пользователей kind): пересоздай кластер с отключённым kindnet и поставь Calico. Все объекты из уроков 5.1-5.11 придётся применить заново, это примерно тот же путь, что в [уроке 5.1](01-why-k8s-cluster.md). Сначала добавь на верхний уровень `kind/kind.yaml` блок:

```yaml
networking:
  disableDefaultCNI: true     # не ставить kindnet, сеть поставим сами
```

Затем пересоздай кластер и поставь Calico закреплённой версии (узлы будут `NotReady`, пока Calico не запустится, это нормально):

```bash
kind delete cluster --name notes
kind create cluster --config kind/kind.yaml
kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.30.0/manifests/calico.yaml
kubectl -n kube-system rollout status daemonset/calico-node --timeout=180s
```

После этого повтори проверку из шага 3.

**Объясни себе:**

- Почему таймаут, а не «connection refused»?
- Что случится с Postgres, если убрать `allow-db-from-app` и оставить `default-deny`?
- Почему `allow-dns` нужен именно как egress и на namespace `kube-system`?

**Типичные ошибки:**

- `curl: (28) Resolving timed out after 3000 milliseconds`: для пода внутри `notes` без `allow-dns` DNS заблокирован egress-политикой: добавь `allow-dns`. Тестовый под из `default` так не ответит.
- `error validating data: ... unknown field "namespaceSelectors"`: опечатка в имени поля: правильно `namespaceSelector`.
- Политика применилась, но трафик проходит: политика не выбрала поды (метки, namespace) или CNI не поддерживает NetworkPolicy (для kindnet в новом kind это редкость, но проверь результатом `curl`), см. запасной путь выше.

### Задание 4. Шаг проекта: чарт 0.2.0 с безопасностью

Шаблоны политик собери по образцу, но разрешения проверь для своей схемы связей. Для каждого правила назови, кто к кому получает доступ и зачем; это нужно подтвердить разрешённым и запрещённым запросом из практики. Запоминать все поля API не требуется, а просто получить успешный `helm upgrade` для проверки безопасности недостаточно.

**Цель:** привести чарт `helm/notes` к профилю `restricted`, отдать приложению собственный ServiceAccount без токена и разрешить только нужный входящий трафик.

**Предскажи:** после включения `enforce: restricted` и обновления чарта под будет создан без `/tmp`-тома. Что упадёт: сам под или запрос?

<details markdown="1">
<summary>Ответ</summary>

Скорее всего ничего: «Заметки» с PostgreSQL на диск не пишут, поэтому под создастся и заработает. Допуск (PSA) не проверяет, куда пишет процесс, он проверяет только поля манифеста. Если бы приложение писало в `/tmp`, ошибка `Read-only file system` появилась бы позже, в рантайме. `emptyDir` в `/tmp` мы добавляем заранее, как страховку.

</details>

**Шаги:**

1. Обнови `k8s/base/00-namespace.yaml`:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: notes
  labels:
    # Пода, нарушающего профиль restricted, в namespace не будет
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: v1.36   # правила профиля версии 1.36, как в кластере kind из 5.1
    pod-security.kubernetes.io/warn: restricted
```

2. Postgres от root под `restricted` не пройдёт. В `k8s/base/40-postgres.yaml` добавь в шаблон пода (в `spec.template.spec`, образ `postgres:18` умеет работать от uid 999). Разбор: `runAsUser: 999` запуск от пользователя `postgres` (uid 999 в образе), `fsGroup: 999` делает том с данными доступным для группы 999, остальное требования профиля:

```yaml
      securityContext:
        runAsNonRoot: true
        runAsUser: 999
        runAsGroup: 999
        fsGroup: 999
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: postgres
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: {drop: [ALL]}
```

Так же поправь CronJob `pg-backup` в `60-pg-backup-cronjob.yaml`: без этого следующий запуск бэкапа упрётся в `violates PodSecurity`. В шаблон пода (`jobTemplate.spec.template`) добавь метку (по ней её пускает `allow-db-from-app`) и те же поля, а контейнеру `pg-dump` ограничения:

```yaml
      template:
        metadata:
          labels:
            app.kubernetes.io/name: pg-backup   # по этой метке пускает NetworkPolicy
        spec:
          securityContext:
            runAsNonRoot: true
            runAsUser: 999
            runAsGroup: 999
            fsGroup: 999                        # том pg-backups станет доступен на запись
            seccompProfile: {type: RuntimeDefault}
          containers:
            - name: pg-dump
              securityContext:
                allowPrivilegeEscalation: false
                capabilities: {drop: [ALL]}
```

3. Файл `helm/notes/templates/serviceaccount.yaml`. Разбор: {% raw %}`{{ .Release.Name }}`{% endraw %} подставляет имя релиза (`notes`), а `automountServiceAccountToken: false` отключает монтирование токена:

{% raw %}
```yaml
# ServiceAccount приложения: токен API «Заметкам» не нужен
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ .Release.Name }}
automountServiceAccountToken: false
```
{% endraw %}

4. Файл `helm/notes/templates/networkpolicy.yaml`. Он разрешает внутрь приложения только прокси Gateway и порт 8080, а наружу только Postgres:

{% raw %}
```yaml
{{- if .Values.networkPolicy.enabled }}
# Внутрь приложения пускаем только прокси Gateway, наружу только в БД
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .Release.Name }}
spec:
  podSelector:
    matchLabels:
      {{- include "notes.selectorLabels" . | nindent 6 }}
  policyTypes: [Ingress, Egress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: envoy-gateway-system
      ports:
        - {protocol: TCP, port: 8080}
  egress:
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: postgres
      ports:
        - {protocol: TCP, port: 5432}
{{- end }}
```
{% endraw %}

Эта политика выбирает поды по метке: хелпер `notes.selectorLabels` из урока 5.9 выдаёт ровно `app.kubernetes.io/name: notes`, то есть ту же метку, что стоит на подах и в selector Service `notes`. Если метка в подах и в политике разойдётся, политика молча не выберет ни одного пода и перестанет действовать. DNS для этого пода уже разрешён политикой `allow-dns` из задания 3 (разрешения складываются).

5. В `helm/notes/templates/deployment.yaml` в шаблон пода добавь (хелпер `notes.selectorLabels` из урока 5.9):

{% raw %}
```yaml
    spec:
      serviceAccountName: {{ .Release.Name }}
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: notes
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          volumeMounts:
            - {name: tmp, mountPath: /tmp}
      volumes:
        - name: tmp
          emptyDir: {}
```
{% endraw %}

Остальные поля контейнера (image, env, пробы) остаются как в 0.1.1. Если в твоём `deployment.yaml` уже есть `volumes` или `volumeMounts`, дописывай элементы в существующие списки, а не создавай второй ключ.

6. В `values.yaml` добавь `networkPolicy.enabled: true` (блок `networkPolicy:` с ключом `enabled: true` внутри), в `Chart.yaml` подними `version: 0.2.0`. Проверь и выкати. Файлы базы ты правил, а применяешь их через overlay dev из [урока 5.10](10-kustomize.md): `kubectl apply -f` по самим файлам базы снял бы патчи dev (ресурсы Postgres, расписание бэкапа, метку `environment`). `helm upgrade ... --wait` ждёт готовности подов:

```bash
helm lint helm/notes
helm template notes helm/notes | grep -c 'kind: NetworkPolicy'
kubectl apply -k k8s/overlays/dev
helm upgrade notes helm/notes -n notes --wait --timeout 3m
```

**Что должно получиться:**

```text
==> Linting helm/notes
[INFO] Chart.yaml: icon is recommended

1 chart(s) linted, 0 chart(s) failed
1
namespace/notes configured
...
statefulset.apps/postgres configured
cronjob.batch/pg-backup configured
...
Release "notes" has been upgraded. Happy Helming!
NAME: notes
LAST DEPLOYED: Mon Oct 26 12:00:00 2026
NAMESPACE: notes
STATUS: deployed
REVISION: 3
DESCRIPTION: Upgrade complete
```

Формат примерный: номер ревизии, время и строки `NOTES:` в конце у тебя будут свои, а кластер в этой редакции урока не запускался. Главное, что должно совпасть: `STATUS: deployed` и ровно одна политика в `helm template`.

Остальные объекты базы `apply -k` напечатает как `unchanged`. Postgres перезапустится с новыми настройками, а ресурсы из патча dev останутся на месте.

7. Проверь итог: трафик через Gateway идёт, из чужого пода нет, права контейнера ограничены. Разбор: `exec deploy/notes -- id` печатает uid процесса; `touch /x` пытается создать файл в корне (должно упасть), `touch /tmp/x && echo tmp-ok` создаёт в `/tmp` (должно получиться), `2>&1` направляет ошибки в общий вывод:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://notes.lab/healthz
kubectl -n default exec nettest -- curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://notes.notes.svc:8080/healthz
kubectl -n notes exec deploy/notes -- id
kubectl -n notes exec deploy/notes -- sh -c 'touch /x 2>&1; touch /tmp/x && echo tmp-ok'
```

```text
200
000
uid=10001(notes) gid=10001(notes) groups=10001(notes)
touch: cannot touch '/x': Read-only file system
tmp-ok
```

Формат примерный. Имя `notes` в скобках берётся из образа: пользователя создаёт Dockerfile из [урока 4.2](../04-docker/02-dockerfile.md). Если в твоём образе пользователя с таким именем нет, будет `uid=10001 gid=10001 groups=10001` без скобок, и это тоже верно: важен номер, а не имя.

**Как читать вывод:** `200` через `notes.lab` значит, что Gateway (namespace `envoy-gateway-system`) прошёл через политику. `000` из `nettest`: чужой под отсечён. `uid=10001`: приложение не root. `Read-only file system` в корне и `tmp-ok` в `/tmp`: read-only корень работает, а `emptyDir` доступен для записи.

Тестовый под `nettest` больше не нужен, удали его: `kubectl -n default delete pod nettest`.

Закоммить: `git add k8s helm && git commit -m "5.12: PSS restricted, RBAC, NetworkPolicy, chart 0.2.0"`. Эталон: [project/notes](https://github.com/distinguished-sre/learning/tree/main/devops/project/notes).

**Объясни себе:**

- Почему разрешён только namespace `envoy-gateway-system`, а не вся сеть?
- Зачем `automountServiceAccountToken: false` и на SA, и на поде?
- Что изменится для атакующего, получившего RCE (remote code execution, выполнение кода) в поде?

**Типичные ошибки:**

- `Error creating: pods "notes-..." is forbidden: violates PodSecurity "restricted:v1.36": ...` (при `enforce-version` в тексте версия правил, без неё `latest`): в шаблоне не хватает одного из полей: читай список в тексте ошибки и добавь.
- `Error: UPGRADE FAILED: ...` с упоминанием поля `seccompProfile`: оно вложено не туда (напрямую в контейнер, а не в его `securityContext`). Helm 4 применяет манифесты через server-side apply и пишет что-то вроде `field not declared in schema`, более старый Helm или `kubectl apply` пишут `unknown field "spec.template.spec.containers[0].seccompProfile"`. Точный текст зависит от версий, ищи в нём имя поля и проверь отступы.
- `PermissionError: [Errno 30] Read-only file system: '/app/...'`: приложение пишет вне `/tmp`: смонтируй `emptyDir` и туда или найди, что пишет.
- `curl: (28) Connection timed out` через `notes.lab`: политика не пускает Gateway: проверь имя namespace прокси (`kubectl get pods -A | grep envoy`).

> Нейросеть не знает твои метки и пространства имён: любой её YAML проверяй через `auth can-i` и тест трафика, а не принимай на веру.
{: .ai}

## Сломай и почини

Скачай скрипт, сверь контрольную сумму и запусти сценарий. Сумма защищает только от обрыва загрузки, но не от подмены файла в репозитории: на работе чужие скрипты сначала читают и только потом запускают. Здесь скрипт короткий, его можно прочесть сразу, но интереснее сначала найти причину сам, а прочесть после решения. Нужны все четыре задания урока (namespace с `enforce: restricted`, чарт 0.2.0). Запускай без `sudo`:

```bash
curl -fsSL -o /tmp/break-5.12.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.12/break.sh
echo "a97a6afd3d53440e61562d93a90cd09694a663fb5fe9c646120796e39470d0e4  /tmp/break-5.12.sh" | sha256sum -c -
bash /tmp/break-5.12.sh 1
```

Если `sha256sum -c` печатает не `OK`, скрипт не запускай. На macOS вместо `sha256sum` используй `shasum -a 256 -c -`. Номера сценариев 1-4. Вернуть как было: `bash /tmp/break-5.12.sh fix`.

### Симптом

Сценарий 1: приложение отвечает 500 или не может подключиться к базе, в логах ошибки разрешения имён. Сценарий 2: после выката новый под не появляется, `rollout status` висит. Сценарий 3: под запущен, но не Ready (0/1), записать заметку нельзя. Сценарий 4: служебной учётке `report-bot` команда `kubectl ... get pods` возвращает `Forbidden`.

Для сценариев 1-3 после запуска сделай выкатку (`kubectl -n notes rollout restart deploy/notes`) или удали под, чтобы изменения проявились в новых подах.

### Гипотезы

Для каждого симптома назови минимум две причины: что изменилось последним (`kubectl get events`, `helm history`) и на каком уровне проблема: допуск пода, сеть или права API.

### Проверки

```bash
kubectl -n notes get events --sort-by=.metadata.creationTimestamp | tail -15
kubectl -n notes describe replicaset -l app.kubernetes.io/name=notes | tail -15
kubectl -n notes logs deploy/notes --tail=30
kubectl -n notes get networkpolicy
kubectl auth can-i '<глагол>' '<ресурс>' --as='<субъект>' -n notes
```

### Исправление

<details markdown="1">
<summary>Разбор всех сценариев</summary>

1. **Нет разрешения на DNS при `default-deny`.** Скрипт удаляет политику `allow-dns` из задания 3. Симптом: `Temporary failure in name resolution` или `could not translate host name "db"`. Проверка: `kubectl -n notes get networkpolicy` не показывает `allow-dns`, `kubectl -n notes exec deploy/notes -- getent hosts db` не отвечает (или `nslookup` виснет). Исправление: `kubectl apply -f k8s/base/70-netpol-default-deny.yaml` (вернёт `allow-dns`) или `bash /tmp/break-5.12.sh fix`. Урок: `default-deny` без `allow-dns` ломает любое обращение по имени.
2. **`violates PodSecurity`.** В Deployment включили `allowPrivilegeEscalation: true`. Симптом: `rollout status` ждёт, новых подов нет. Проверка: `describe replicaset` показывает `Error creating: pods ... is forbidden: violates PodSecurity "restricted:latest"` со списком полей. Исправление: вернуть `allowPrivilegeEscalation: false`, `helm upgrade`. Ошибка видна в ReplicaSet, а не в Deployment.
3. **`readOnlyRootFilesystem` и запись падает.** В Deployment задана переменная `STORE=file`: приложение хочет писать заметки в файл `/data/notes.txt`, а корень только для чтения. Симптом: под не Ready (проба `/readyz` даёт 503), заметки не сохраняются. Проверка: `kubectl -n notes exec deploy/notes -- env | grep STORE`, `kubectl -n notes exec deploy/notes -- touch /x` даёт `Read-only file system`. Исправление: убрать лишнюю переменную (вернуть `STORE=postgres`), а если приложению правда нужна запись, смонтировать `emptyDir` в этот путь (не отключать read-only).
4. **RBAC forbidden.** У Role `report-reader` только глагол `get`, а `kubectl get pods` требует `list`. Симптом: `Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:notes:report-bot" cannot list resource "pods"`. Проверка: `kubectl auth can-i list pods --as=system:serviceaccount:notes:report-bot -n notes`, `kubectl -n notes get role report-reader -o yaml`. Исправление: добавить глаголы `list` и `watch` в нужную роль, а не выдавать `cluster-admin`.

</details>

## ИИ в помощь

Нейросеть быстро объясняет ошибки `Forbidden` и пишет заготовки политик, но не знает твои метки и пространства имён. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** понять, какой слой остановил запрос.

```text
Я учу безопасность Kubernetes. Вот ошибка и контекст: <вставь текст ошибки, команду и namespace>.
Скажи, какой слой её дал: аутентификация, RBAC, Pod Security или NetworkPolicy, и как это проверить командой.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей слоёв из урока: `Forbidden ... cannot list` это RBAC, `violates PodSecurity` допуск, таймаут NetworkPolicy. Типичная ошибка: совет «выдай cluster-admin» для устранения `Forbidden`.

**Задача:** написать минимальную Role.

```text
Нужна Role для ServiceAccount <имя> в namespace <namespace>, которая читает поды и их логи и больше ничего.
Выдай YAML Role и RoleBinding и объясни каждое поле.
```
{: .wrap}

**Проверь ответ:** проверь `kubectl auth can-i ... --as=system:serviceaccount:<namespace>:<имя>` для разрешённых и запрещённых действий. Типичная ошибка: звёздочка в `verbs` или `resources`.

**Задача:** составить NetworkPolicy.

```text
Нужна NetworkPolicy: в под с меткой <метка базы> пускать только поды с метками <метки> на порт <порт>.
Выдай default deny и разрешающую политику. Что ещё нужно открыть для DNS?
```
{: .wrap}

**Проверь ответ:** убедись, что метки в политике совпадают с `kubectl get pods --show-labels`, а DNS разрешён. Типичная ошибка: политика без egress к CoreDNS и непроверенный сетевой плагин.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| API-сервер (kube-apiserver) | точка входа управления кластером, через неё идут все запросы |
| Capabilities | привилегии root, разложенные на отдельные кусочки |
| CNI | сетевой плагин, который создаёт сеть подов и выполняет NetworkPolicy |
| CoreDNS | DNS-сервер кластера в namespace `kube-system` |
| Default deny | запретить всё по умолчанию и разрешать только нужное |
| `emptyDir` | временный записываемый каталог, живущий, пока жив под |
| `enforce` / `warn` / `audit` | режимы PSA: запретить / предупредить / записать в журнал |
| `forbidden` (403) | «знаю, кто ты, но тебе нельзя» |
| Ingress (объект) | правила входа внешнего трафика в кластер; в курсе вместо него Gateway API (урок 5.4) |
| Ingress и Egress в NetworkPolicy | входящий и исходящий трафик пода; не путай с объектом Ingress выше |
| NetworkPolicy | объект, описывающий, какой трафик разрешён к подам и от них |
| Pod Security Admission (PSA) | встроенный контроллер, применяющий профили по меткам namespace |
| Pod Security Standards (PSS) | три готовых профиля требований к подам: `privileged`, `baseline`, `restricted` |
| RBAC | управление доступом по ролям: кому какие действия над какими ресурсами |
| RCE (Remote Code Execution) | ситуация, когда атакующий заставляет твою программу выполнить его команды |
| Role / ClusterRole | список разрешений в одном namespace / на весь кластер |
| RoleBinding / ClusterRoleBinding | выдача роли субъекту в namespace / на весь кластер |
| root, uid 0 | администратор в Linux, процесс с почти неограниченными правами |
| seccomp | фильтр системных вызовов, которые процессу разрешено делать |
| securityContext | блок манифеста с настройками безопасности пода и контейнера |
| ServiceAccount (SA) | учётка программы внутри пода |
| Verb (глагол) | действие: `get`, `list`, `watch`, `create`, `delete` и т. д. |
| Авторизация | проверка «что тебе можно» |
| Аутентификация | проверка «кто ты» |
| Допуск (admission) | проверка самого объекта по правилам перед сохранением |
| Защита в глубину | несколько независимых преград на пути атаки, а не один замок |
| Метка (label) | пара «ключ: значение» на объекте, по ней объекты выбирают селекторами |
| Принцип наименьших привилегий | давать ровно те права, которые нужны для работы |
| Селектор (selector) | условие отбора объектов по меткам: `matchLabels`, `matchExpressions`, пустой `{}` (все) |
| Уязвимость | ошибка в программе, которой можно воспользоваться для атаки |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- Проверено командами: `helm lint`, `helm template` (Helm v4.3.0) на учебном чарте с `deployment.yaml`, `serviceaccount.yaml`, `networkpolicy.yaml` из урока (1 NetworkPolicy при `networkPolicy.enabled: true`), `kubeconform -strict -summary` (v0.8.0) для RBAC, NetworkPolicy, namespace, фрагментов Postgres и отрисованного чарта: без замечаний; `shellcheck` для `break.sh` без замечаний.
- Не прогонялось: кластер kind не запускался. Вывод `kubectl auth can-i`, предупреждения PSA, поведение NetworkPolicy и результаты `curl` написаны по документации Kubernetes, на кластере не воспроизводились; числа и тексты примерные. `break.sh` проверен только `shellcheck` и чтением, на кластере не запускался.
- Kubernetes, kind: версии из урока 5.1 (kind v0.33.0). Calico v3.30.0 в запасном пути указан как закреплённая версия и запуском не проверялся. Правила PSA с `enforce-version` сверь с документацией своей версии Kubernetes.
- Envoy Gateway: v1.9.2, PostgreSQL: 18
- curlimages/curl: 8.14.1

## Итог урока: ты умеешь

- [ ] умею объяснить, почему в кластере нужна защита в глубину, и назвать три слоя и цепочку проверок API
- [ ] умею создать ServiceAccount, Role и RoleBinding и проверить границы через `kubectl auth can-i --as`
- [ ] умею читать ошибку `forbidden` и находить, какого права не хватает
- [ ] умею включить Pod Security `restricted` поэтапно (warn, audit, enforce)
- [ ] умею настроить `securityContext`: не root, read-only корень, drop ALL, seccomp, `emptyDir` для `/tmp`
- [ ] умею написать default deny и разрешения для DNS, БД и Gateway
- [ ] умею проверить, что NetworkPolicy реально применяется CNI, а не только принята API
- [ ] умею починить `violates PodSecurity` и `Read-only file system`
- [ ] умею выпустить чарт 0.2.0 с ServiceAccount без токена и NetworkPolicy

**Дальше:** [Урок 5.13: Диагностика Kubernetes: разбор поломок](13-k8s-troubleshooting.md)
