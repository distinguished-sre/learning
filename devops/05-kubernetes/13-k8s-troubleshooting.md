---
layout: lesson
title: "Диагностика Kubernetes: разбор поломок"
topic: 5
lesson: "5.13"
time: "3 ч"
---

## Зачем это нужно

В два часа ночи алерт (автоматическое сообщение мониторинга «что-то сломалось») говорит «под не работает», а не «у тебя опечатка в теге образа». **Под** (pod) это запущенный контейнер приложения, минимальная единица Kubernetes ([урок 5.2](02-pods-deployments.md)). Кто ищет причину наугад, тратит час, а кто идёт по одному алгоритму, находит за пять минут. Вот эта опечатка глазами дежурного:

<div class="viz" data-viz="ui-terminal" data-title='notes: под не стартует' data-steps='[{"cmd":"kubectl get pods -n notes","out":"NAME                     READY   STATUS             RESTARTS   AGE\nnotes-7d9f6c8b4-h5j2k    0/1     ImagePullBackOff   0          3m","mark":["ImagePullBackOff","0/1"]}]'></div>

`ImagePullBackOff` значит «не могу скачать образ», но почему, статус не говорит. Это видно в карточке пода (`kubectl describe pod ...`), в самом низу:

```text
Warning  Failed   2m   kubelet  Failed to pull image "ghcr.io/dev/notes:0.4.O": not found
```

В теге образа вместо нуля стоит буква `O`. Статус говорит, где болит, а события из карточки говорят, почему.

Почти любая поломка в Kubernetes видна в четырёх местах: статус пода (короткое слово в `kubectl get pods`), события (events: записи кластера «что с объектом произошло»), описание (describe: подробная карточка объекта) и логи (то, что сама программа пишет о своей работе). Умение пройти их по порядку проверяют на собеседованиях фразой «под не стартует, твои действия».

Шаг проекта: в «Заметках» появляется `docs/runbooks/k8s-triage.md`, короткий алгоритм разбора пода для дежурного. Код и манифесты проекта не меняются.

## Что нужно знать

- [Урок 1.4: процессы и сигналы](../01-linux/04-processes-signals.md): что такое процесс, код завершения (число, с которым программа сообщает системе, как закончила: 0 «всё хорошо», остальное «что-то не так») и сигналы SIGTERM («заверши работу аккуратно») и SIGKILL («прекрати немедленно», процесс не успевает ничего сохранить). Из них вырастает разбор кодов выхода.
- [Урок 5.2: поды и Deployment](02-pods-deployments.md): жизненный цикл пода, `describe`, `logs`.
- [Урок 5.3: Service и DNS кластера](03-services-dns.md): Service даёт подам постоянный адрес; selector (условие отбора «мои поды те, у которых такая метка») решает, какие поды входят в Service; endpoints (endpoints, «конечные адреса») это список найденных подов. Пустой список значит, что запросу некуда идти.
- [Урок 5.5: хранилище и StatefulSet](05-storage-statefulset-postgres.md): PVC (PersistentVolumeClaim, заявка на диск: «мне нужен диск такого размера») и `postgres-0` (первый под базы данных).
- [Урок 5.6: ConfigMap и Secret](06-config-secrets.md): `envFrom`, ключи Secret `notes-db`.
- [Урок 5.7: пробы, ресурсы, выкатка](07-probes-resources-rollouts.md): readiness и liveness (две проверки «под готов принимать запросы» и «под жив»), requests и limits (сколько ресурсов под просит и сколько ему максимум можно), OOMKilled (контейнер убит за то, что занял больше памяти, чем разрешено).
- [Урок 5.9: Helm](09-helm.md): релиз, `helm history`, `helm rollback`.
- [Урок 5.12: безопасность кластера](12-k8s-security.md): PSS, NetworkPolicy, RBAC: они тоже дают поломки.
- [Урок 2.8: путь запроса и диагностика](../02-network/08-request-path-troubleshooting.md): идея «идти по пути слой за слоем».

## Картина целиком

Диагностика идёт от дешёвого к дорогому: статус и события, потом describe и логи, потом сеть. Под проходит несколько стадий, и каждая ломается по-своему. Узнай, **на какой стадии** он остановился, и половина причин отпадёт: если образ не скачался, искать ошибку в коде бессмысленно, он ещё не запускался.

```mermaid
flowchart TD
    %% look warn: S1 S7 | bad: S3 S4 S6 | ok: S8
    S1["Pending<br>создан, нет узла; смотреть: события (планировщик)"] --> S2["ContainerCreating<br>узел выбран; смотреть: события (kubelet, тома)"]
    S2 --> S3["ErrImagePull / ImagePullBackOff<br>образ скачивается; смотреть: событие Failed"]
    S3 --> S4["CreateContainerConfigError<br>конфиг; смотреть: событие, Secret/ConfigMap"]
    S4 --> S5["Running<br>процесс запущен; смотреть: логи"]
    S5 --> S6["CrashLoopBackOff<br>процесс упал; смотреть: логи --previous, код выхода"]
    S5 --> S7["Running, но READY 0/1<br>проба не прошла; смотреть: события Unhealthy"]
    S5 --> S8["Running 1/1 Ready<br>здоров; дальше сеть: Service, EndpointSlice, Gateway"]
```

Три вопроса на любой поломке: **где остановился** (статус), **что говорит система** (события и describe), **что говорит приложение** (логи).

## Теория

### Стадии жизни пода и почему их надо знать

Между `kubectl apply` и работающим приложением под проходит цепочку, и в ней участвуют разные компоненты:

1. **Планировщик** (scheduler) выбирает узел (node, машину кластера), на котором хватает места. Пока узел не выбран, под в статусе `Pending`.
2. **Kubelet**, агент на узле, готовит тома (диски) и собирает конфигурацию из Secret и ConfigMap.
3. **Контейнерный рантайм** скачивает образ и запускает процесс.
4. **Kubelet** запускает пробы, следит за процессом и перезапускает его при падении.

Каждый компонент пишет свои сообщения, поэтому стадия подсказывает, где читать. При `Pending` виноват планировщик, при `ImagePullBackOff` образ или реестр, и в обоих случаях логов приложения нет: контейнер не запускался, писать их было некому. «Под красный» ещё не значит «приложение сломано».

> **Главное:** под проходит стадии планирование, подготовка узла, скачивание образа, запуск; статус говорит, на какой он остановился, и это отсекает лишние причины.
{: .key}

### Алгоритм: четыре команды и порядок

Сначала узнай, **где** остановился под, и только потом ищи **почему**:

1. **Статус.** `kubectl get pods -n notes -o wide` (`-n` выбирает namespace, `-o wide` добавляет IP пода и узел). Смотри `STATUS`, `READY` (сколько контейнеров готово из скольких) и `RESTARTS`.
2. **События.** `kubectl get events -n notes --sort-by=.metadata.creationTimestamp`. Свежие окажутся в конце.
3. **Описание.** `kubectl describe pod <имя> -n notes`: блок `State` / `Last State` и `Events` в самом конце.
4. **Логи.** `kubectl logs <под> -n notes`, для уже упавшего запуска с `--previous`.

Если под здоров, а сервис не отвечает, идём по сети: Service, EndpointSlice, Gateway (уроки 5.3 и 5.4).

Порядок такой, потому что каждый шаг даёт больше текста, чем предыдущий: статус это строка, describe уже экран. К тому же статус есть всегда, а логи нет.

Чего не делать: сразу `kubectl delete pod`. Deployment создаст новый под, логи и события старого пропадут, а причина останется.

> **Главное:** порядок такой: статус, события, `describe`, логи; идёшь от дешёвого к дорогому и останавливаешься, когда причина найдена.
{: .key}

### Статус пода как карта

**`Pending`.** Под записан в базу кластера (etcd), но ни на какой узел не поставлен. Планировщику мешает одно из четырёх: на узлах не хватает свободных `requests` (урок [5.7](07-probes-resources-rollouts.md)); на узле taint, пометка «без разрешения не ставить»; нет узла с меткой из `nodeSelector`; не монтируется PVC (урок [5.5](05-storage-statefulset-postgres.md)). В событиях тогда `FailedScheduling`.

**`ContainerCreating`.** Узел выбран, kubelet собирает контейнер. Зависает, если не монтируется том или нет Secret или ConfigMap, на который ссылается под.

**`ErrImagePull` / `ImagePullBackOff`.** Образ не скачался: опечатка в имени или теге, реестр приватный, а пароля нет (нужен `imagePullSecrets`), нет сети до реестра. `ErrImagePull` это сама ошибка, `ImagePullBackOff` «жду и пробую снова».

**`CreateContainerConfigError`.** Образ есть, но `secretKeyRef` указывает на ключ, которого нет в Secret, или не существует ConfigMap.

**`CrashLoopBackOff`.** Процесс стартует и завершается (ошибка, нехватка памяти, неверная команда), kubelet перезапускает его с **растущей паузой** (backoff): по умолчанию 10, 20, 40 секунд и так до 5 минут.

**`Running`, но `0/1 READY`.** Процесс жив, но **readiness-проба** («готов ли под принимать трафик») не проходит. Такой под не перезапускают, а убирают из списка адресов Service: под «зелёный», а пользователь видит 503.

**`OOMKilled`** (виден в `Last State`). Процесс превысил `limits.memory` и убит ядром (out of memory, «кончилась память»), код выхода 137.

**`Error` / `Completed`.** Контейнер завершился, и перезапускать его не должны: это нормально для Job (урок [5.8](08-jobs-cronjob-daemonset.md)).

| Статус | Стадия | Что искать |
|---|---|---|
| `Pending` | под не размещён на узле | события `FailedScheduling` |
| `ContainerCreating` | контейнер готовится | том не смонтировался, нет Secret или ConfigMap |
| `ErrImagePull` / `ImagePullBackOff` | образ не скачивается | имя и тег, реестр, `imagePullSecrets`, сеть |
| `CreateContainerConfigError` | контейнер не создан из-за конфига | ключ в Secret или ConfigMap |
| `CrashLoopBackOff` | стартует и падает, пауза растёт | `logs --previous`, код выхода |
| `Running`, `0/1 READY` | процесс жив, проба не проходит | путь пробы, зависимость (БД), события `Unhealthy` |
| `OOMKilled` (`Last State`) | код 137, память выше limit | лимит `memory`, утечка |
| `Error` / `Completed` | завершился Job или контейнер | код выхода, логи |

> **Прикинь сам:** под `Running`, `READY 0/1`, рестартов 0. Перезапустит ли его Kubernetes?
{: .predict}

Нет: readiness только убирает под из Service, перезапускает liveness. Причину ищи в событиях `Unhealthy`.

> **Проверь понимание:** под в `CrashLoopBackOff`, а `kubectl logs` показывает пару строк нового запуска. Как увидеть причину прошлого падения и что ещё посмотреть в `describe`?

<details markdown="1">
<summary>Ответ</summary>

`kubectl logs <под> --previous` покажет лог прошлого запуска. В `describe pod` посмотри `Last State`: `Reason` и `Exit Code` скажут, кто завершил процесс (приложение само, память, kubelet по пробе).

</details>

> **Главное:** каждый статус указывает на свою стадию: `Pending` планировщик, `ImagePullBackOff` образ, `CrashLoopBackOff` падение процесса, `0/1 READY` проба.
{: .key}

### Другие статусы и узел

- **`Init:0/1`, `Init:Error`, `Init:CrashLoopBackOff`.** Под ещё проходит init-контейнеры (должны завершиться до запуска основного, урок [5.2](02-pods-deployments.md)). Лог бери у них: `kubectl logs <под> -n notes -c <имя init-контейнера>`.
- **`Terminating`, который не заканчивается.** Под удалён, но не исчезает. Частая причина в **finalizers** (записи в объекте «перед удалением сделай такую-то уборку»; пока контроллер не снимет запись, объект остаётся). Посмотри: `kubectl get pod <под> -n notes -o jsonpath='{.metadata.finalizers}'`. Вторая причина: узел с подом недоступен. Убирать finalizer руками нельзя, пока не понял, кто его поставил и почему не снял.

  Пример, когда это всё же делают. Namespace завис в `Terminating`, потому что в нём остался объект CRD (расширение Kubernetes своим видом объектов, урок 5.10), а сам CRD уже удалили и контроллера, который снял бы finalizer, больше нет. Сначала найди, что держит: `kubectl get ns <имя> -o jsonpath='{.status.conditions}'`. Если контроллера точно нет, finalizer снимают патчем: `kubectl patch <вид> <имя> -n <ns> --type=merge -p '{"metadata":{"finalizers":null}}'`. Риск: если finalizer охранял внешний ресурс (диск в облаке, запись в DNS, балансировщик), после снятия объекта в кластере не станет, а внешний ресурс останется бесхозным и будет стоить денег.
- **Почему под удаляется не сразу.** Kubernetes шлёт процессу `SIGTERM` и ждёт `terminationGracePeriodSeconds` (по умолчанию 30 секунд), потом шлёт `SIGKILL`, так что 30 секунд в `Terminating` нормальны. `kubectl delete pod --force --grace-period=0` убирает запись из API, не дожидаясь kubelet. Для StatefulSet это опасно: появится новый `postgres-0`, пока старый процесс ещё может работать, и две копии окажутся с одним именем и, возможно, одним диском.
- **`Evicted`.** Узел выселил под из-за нехватки памяти или диска, причина в `describe pod` (`Reason: Evicted`, поле `Message`). Такие записи можно удалить, а искать надо нехватку ресурсов на узле.
- **Поды на узле `NotReady`.** Если сразу много подов в `Unknown` или `Terminating` и все на одном узле, смотри узел: общая беда указывает на общую причину. `kubectl get nodes` покажет `NotReady`, а `kubectl describe node <узел>` в блоке `Conditions` покажет причину: `Ready`, `MemoryPressure`, `DiskPressure`, `PIDPressure` (слишком много процессов). События узлов: `kubectl get events -A --field-selector involvedObject.kind=Node`.

### События и describe: где система объясняет себя

**События** пишут планировщик (`FailedScheduling`) и kubelet (`Failed` не скачался образ, `BackOff` перезапуск с паузой, `Unhealthy` проба не прошла). Живут они около часа, поэтому в инциденте смотри сразу, а важное копируй в заметки. `Type: Warning` это проблема, `Normal` информация.

Сортируй по `.metadata.creationTimestamp`: у событий в новом формате `lastTimestamp` может быть пустым. Нужную причину отберёт `--field-selector reason=FailedScheduling`.

`kubectl describe pod` читай сверху вниз:

- `Status`, `Node`, `IP`: где живёт под;
- `Containers` -> `State` (что сейчас) и `Last State` (как кончился прошлый запуск): здесь `Reason` и `Exit Code`;
- `Conditions`: `PodScheduled`, `Initialized`, `ContainersReady`, `Ready`; значение `False` показывает, где остановились;
- `Events` в самом низу: последняя строка чаще всего и есть причина.

> **Главное:** события живут около часа, `describe` читай по порядку: `State`, `Last State`, `Conditions`, `Events` в самом низу.
{: .key}

### Код выхода: как процесс объясняет свою смерть

**Код выхода** (exit code) это число, с которым завершился процесс (урок [1.4](../01-linux/04-processes-signals.md)). Ноль значит «всё хорошо», любое другое значит «что-то пошло не так». В `describe` он виден в `Last State`.

- `0`: завершился штатно;
- `1`: общая ошибка приложения, смотри логи;
- `2`: часто неверные аргументы или файл не найден (интерпретатор Python выдаёт 2, если не может открыть скрипт);
- `137`: убит сигналом 9 (SIGKILL): чаще `OOMKilled` (память) или kill по `livenessProbe` после таймаута;
- `143`: остановлен сигналом 15 (SIGTERM): при выкатке это нормально.

<details markdown="1">
<summary>Для любопытных: коды 126, 127 и 128</summary>

- `128` с `Reason: StartError`: бинарь из `command` не найден или не запускается (контейнер даже не создан; так в containerd, который использует kind).
- `126` и `127` увидишь, только если команда запущена через оболочку (`sh -c`): файл не исполняемый (`126`) или не найден (`127`).

</details>

Формула для сигналов: `128 + номер сигнала`. Сигнал 9 даёт 137, сигнал 15 даёт 143. SIGKILL нельзя перехватить, процесс не успевает ничего записать в лог: поэтому у `OOMKilled` в логах приложения тишина.

Пример: `Reason: Error`, `Exit Code: 2` и в логах `python: can't open file '/no/such/app.py'` значат, что не найден файл запуска. `Reason: OOMKilled`, `Exit Code: 137` и пустые логи говорят о памяти.

Осторожно: `137` не всегда `OOMKilled`. Если `Reason` другой, а в событиях `Liveness probe failed`, процесс убил kubelet.

> **Главное:** код `128 + номер сигнала`: 137 это SIGKILL (чаще `OOMKilled`), 143 это SIGTERM; 0, 1 и 2 говорят о штатном завершении и ошибках приложения.
{: .key}

### Логи упавшего запуска

`kubectl logs <под>` показывает лог **текущего** контейнера. После перезапуска там пусто или первые строки нового запуска, а причина лежит в **предыдущем**: его покажет `--previous` (коротко `-p`). Ещё пригодятся `--tail=20` (последние 20 строк), `-l app.kubernetes.io/name=notes` (все поды с меткой) и `-f` (следить за новыми строками).

Если контейнер ни разу не стартовал, ошибка `previous terminated container ... not found` не баг, а подсказка: падений ещё не было. А при `OOMKilled` текста об OOM в логе не будет, причину покажет `describe`.

> **Главное:** `logs` показывает текущий контейнер, а причина падения лежит в `--previous`; если контейнер не стартовал, логов нет.
{: .key}

### Под здоров, а сайт не отвечает: путь запроса

Если под `Running` и `1/1 Ready`, а клиент получает ошибку, идём по пути запроса изнутри наружу (как в уроке [2.8](../02-network/08-request-path-troubleshooting.md)):

```mermaid
flowchart LR
    %% look user: B | net: G S | app: P | data: D PG
    B["Браузер, curl"] --> G["Gateway (Envoy)<br>Accepted / Programmed"] --> H["HTTPRoute<br>правила маршрута"] --> S["Service notes<br>selector = метки?"] --> E["endpoints<br>Ready-адреса"] --> P["под notes<br>логи, пробы"] --> D["db (Service)"] --> PG["postgres-0"]
```

**Service** даёт группе подов постоянное имя и адрес, а **selector** (отбор по меткам) решает, какие Ready-поды в неё входят. Найденные адреса называются **endpoints**, и если список пуст, трафику некуда идти.

Проверки по порядку:

1. `kubectl get endpointslices -l kubernetes.io/service-name=notes -n notes`: пустой список значит, что selector не совпал с метками подов или нет Ready-подов. EndpointSlice хранит адреса Service; старый `kubectl get endpoints` ещё работает, но печатает предупреждение, что объект устарел.
2. `kubectl get svc notes -n notes -o wide` и `kubectl get pods -n notes --show-labels`: сравни selector и метки.
3. `kubectl port-forward svc/notes 8080:8080 -n notes` и `curl http://127.0.0.1:8080/readyz`: порт пробрасывается с твоей машины в кластер в обход Gateway. Так работает, значит проблема выше: Gateway или HTTPRoute.
4. `kubectl get gateway,httproute -n notes`: условия `Accepted` и `Programmed`.
5. Если дело в БД: `kubectl get endpointslices -l kubernetes.io/service-name=db -n notes`, статус `postgres-0`, события про PVC.
6. Если после урока 5.12 всё оборвалось: `kubectl get networkpolicy -n notes`. Политика молча отбрасывает пакеты, клиент видит таймаут. `port-forward` идёт через kubelet и под политику не попадает, поэтому работающий `port-forward` при мёртвом Gateway часто указывает именно на неё.

Коды ответа Gateway говорят, кто в цепочке не смог:

| Код | Что значит | Куда смотреть |
|---|---|---|
| `503` | у маршрута нет живых адресов (пустой EndpointSlice, все поды не Ready) или соединение с подом сброшено до ответа (`upstream connect error or disconnect/reset before headers`) | EndpointSlice, `READY` подов, пробы |
| `502` | апстрим (под) ответил некорректным HTTP | логи приложения |
| `504` | апстрим не ответил вовремя | время ответа приложения, нагрузка, БД |

> **Главное:** иди по пути запроса: EndpointSlice, метки подов, `port-forward`, Gateway и HTTPRoute, NetworkPolicy; пустой список адресов значит, что selector не совпал или нет Ready-подов.
{: .key}

### Сначала откат, потом разбор

Первая цель инцидента: **вернуть сервис**, а не понять причину. Если сломалось сразу после выкатки, откатывай:

- `helm history notes -n notes`: список ревизий релиза, текущая помечена `deployed`;
- `helm rollback notes <ревизия> -n notes`: вернуть релиз к ней;
- или `kubectl rollout undo deployment/notes -n notes`: вернуть Deployment назад. С релизом Helm после этого останется расхождение, убери его через `helm upgrade` (урок [5.9](09-helm.md)).

Данные в базе откат не возвращает: изменения схемы и записей останутся. И это не лечение: ошибочный тег или опечатка в values лежат в репозитории и сломают следующую выкатку, так что после отката всё равно разбирайся.

**Зависшая выкатка не всегда авария.** При `maxUnavailable: 0` (урок [5.7](07-probes-resources-rollouts.md)) старые поды не гасятся, пока новые не готовы. Сначала проверь, отвечает ли сайт.

> **Главное:** первая цель это вернуть сервис: `helm rollback` или `kubectl rollout undo`; откат не лечит причину, она остаётся в репозитории.
{: .key}

### Сначала проверь, где ты: кластер, контекст, namespace

Обидная ошибка диагностики: полчаса смотреть не туда. Две настройки решают, куда попадёт команда:

- **Контекст** (context): выбранная запись в `~/.kube/config`, то есть какой кластер и под каким пользователем. Посмотреть: `kubectl config current-context`, переключить: `kubectl config use-context ИМЯ`.
- **Namespace**: задаётся флагом `-n notes`. Без него берётся namespace из контекста, чаще всего `default`.

Поэтому `No resources found in default namespace.` не значит, что приложения нет: оно в `notes`. Найти, где что живёт, поможет `kubectl get pods -A` (все namespace).

> **Главное:** куда попадёт команда, решают контекст и namespace; «No resources found» не значит, что приложения нет.
{: .key}

### Выкатка через Helm не удалась: как не оставить прод на полпути

`helm upgrade` может оборваться посередине: часть объектов обновлена, новые поды не стали Ready. Страхуют два флага:

- `--wait` говорит: не считай выкатку успешной, пока все поды не станут Ready (или не выйдет время `--timeout`). Без него команда вернётся сразу после отправки манифестов, даже если поды сломаны.
- `--rollback-on-failure` говорит: если выкатка не удалась, вернись на прошлую рабочую ревизию сам. Он включает ожидание `--wait`. В Helm 3 и старых статьях этот флаг называется `--atomic`; в Helm 4 (на нём построен курс) старое имя устарело.

Без них смотри `helm status notes -n notes` и `helm history notes -n notes`. Статус `failed` значит, что выкатка не удалась, `pending-upgrade`, что операция идёт или оборвалась, и вторую запускать нельзя. Откат, и ручной, и автоматический, возвращает только манифесты, не данные в базе.

Что делать, если релиз завис в `pending-upgrade` (например, оборвалась связь или убили CI на середине `helm upgrade`), а новый `helm upgrade` отвечает `another operation (install/upgrade/rollback) is in progress`:

1. Убедись, что операция действительно мертва: ни твой терминал, ни CI-задача, ни коллега `helm` сейчас не запускает. Живую операцию трогать нельзя.
2. Посмотри историю: `helm history notes -n notes`. Найди последнюю ревизию со статусом `deployed`.
3. Откатись на неё: `helm rollback notes <ревизия> -n notes`. Чаще всего этого достаточно, и статус релиза выходит из `pending-upgrade`.
4. Крайний случай, если откат тоже отвечает, что операция идёт: у Helm состояние релиза хранится в Secret вида `sh.helm.release.v1.notes.vN`. Секрет ревизии со статусом `pending-*` можно удалить: `kubectl delete secret sh.helm.release.v1.notes.vN -n notes` (N это номер зависшей ревизии). Сначала убедись, что это именно зависшая ревизия, а не `deployed`: удалив не тот Secret, потеряешь историю релиза.

После этого запусти выкатку заново с `--wait` и `--timeout`.

Пример с битым тегом. Без флагов `helm upgrade` сразу отвечает `deployed`, а поды через минуту в `ImagePullBackOff`: Helm отправил манифесты и Ready не ждал. С `--rollback-on-failure --timeout 3m` он подождёт три минуты, откатит релиз и напечатает ошибку (текст зависит от версии). В `helm history` это выглядит так (вывод примерный, не с кластера):

```text
REVISION  UPDATED   STATUS      CHART        APP VERSION  DESCRIPTION
3         ...       superseded  notes-0.2.0  0.4.1        Upgrade complete
4         ...       failed      notes-0.2.0  0.4.2        Upgrade "notes" failed: timed out waiting for the condition
5         ...       deployed    notes-0.2.0  0.4.1        Rollback to 3
```

Старые поды никто не гасил, и сервис работал.

> **Проверь понимание:** релиз завис в `pending-upgrade`, новый `helm upgrade` отказывается стартовать. Что проверишь первым и чем вернёшь релиз к рабочему состоянию?

<details markdown="1">
<summary>Ответ</summary>

Первым проверяю, что операция мертва: нет живого `helm` и CI-задачи. Потом `helm history`, поиск последней ревизии `deployed` и `helm rollback` на неё. Удаление Secret `sh.helm.release.v1.notes.vN` с зависшей ревизией это крайний случай.

</details>

> **Главное:** `--wait` ждёт Ready, `--rollback-on-failure` откатывает сам (в Helm 3 `--atomic`); статус `failed` и `pending-upgrade` смотри в `helm status`.
{: .key}

### Runbook: что это и из чего состоит

Runbook это короткая памятка для дежурного «при такой поломке делай то-то», чтобы в два часа ночи не вспоминать порядок и не пропускать шаги.

В нём есть симптом («под в `CrashLoopBackOff`»), первые команды, развилки («код 137: смотри память, код 1: смотри логи»), способ отката и условия эскалации, то есть когда перестать искать в одиночку и позвать старшего. Каждая строка это команда или вопрос с ответом «да» или «нет». Например: «Статус `Pending`? Выполни `kubectl describe pod ПОД -n notes` и найди `FailedScheduling`. Написано `Insufficient memory`: уменьши `requests` или добавь узел».

После каждого инцидента, где шага не хватило, runbook дописывают: устаревшая инструкция опаснее отсутствующей.

> **Главное:** runbook состоит из симптома, первых команд, развилок, условий эскалации и способа отката; после каждого инцидента его правят.
{: .key}

### Две поломки сразу: как не запутаться

Причин бывает две. Ты починил одну, а под всё равно не работает, и кажется, что починка не помогла. Поэтому после каждого исправления повторяй порядок: статус, события, `describe`, логи. Если стадия сменилась, первая причина устранена.

Например: `ImagePullBackOff` из-за опечатки в теге. Исправил тег, получил `CreateContainerConfigError`: в Secret нет ключа. Добавил ключ, получил `Running`, но `0/1 READY`: теперь не проходит проба готовности.

> **Главное:** после каждого исправления повторяй порядок: статус, события, `describe`, логи; смена статуса значит, что под прошёл дальше.
{: .key}

### kubectl debug: когда в образе нет инструментов

Образ «Заметок» построен на `python:3.13-slim`, в нём нет `curl`, `wget`, `nslookup` и `ps`, так что `kubectl exec` мало помогает. Утилиты в прод-образ не кладут (лишняя поверхность атаки, урок [4.8](../04-docker/08-image-security.md)). Вместо этого к работающему поду подключают **ephemeral-контейнер**, временный контейнер с инструментами:

```bash
kubectl debug -it -n notes <под> --image=busybox:1.37 --target=notes --profile=restricted -- sh
```

- `-it`: интерактивный терминал;
- `--image=busybox:1.37`: образ с утилитами (`wget`, `nslookup`, `ps`; `curl` в busybox нет);
- `--target=notes`: делить процессы с контейнером `notes`, чтобы видеть их;
- `--profile=restricted`: настройки безопасности под PSS `restricted` (урок [5.12](12-k8s-security.md)), без них кластер отклонит контейнер;
- `-- sh`: команда для запуска.

<details markdown="1">
<summary>Для любопытных: почему busybox запускается не от root</summary>

Профиль `restricted` требует `runAsNonRoot`. Busybox стартует, потому что `runAsUser: 10001` задан на уровне пода и ephemeral-контейнер его наследует. В поде без `runAsUser` добавь флаг `--custom` с файлом, где задан `runAsUser`.

</details>

Сеть у контейнеров пода общая, поэтому `wget -qO- http://127.0.0.1:8080/healthz` и `nslookup db` видят то же, что приложение, включая действие NetworkPolicy. После выхода ephemeral-контейнер остаётся в описании пода, но не работает; убрать его можно только пересозданием пода.

Для узла есть `kubectl debug node/<имя>`. Если нужны `dig`, `curl`, `ss` или `tcpdump`, берут образ `nicolaka/netshoot` (с тем же `--profile=restricted`); он должен скачиваться по правилам твоего кластера.

> **Главное:** ephemeral-контейнер даёт `wget`, `nslookup` и `ps` поверх работающего пода; в namespace с PSS `restricted` нужен `--profile=restricted`.
{: .key}

## Практика

Проверь, что кластер запущен и контекст правильный. `kubectl config current-context` печатает имя выбранного кластера, `kubectl get pods -n notes` список подов:

```bash
kubectl config current-context
kubectl get pods -n notes
```

```text
kind-notes
NAME                     READY   STATUS    RESTARTS   AGE
notes-6d9c7b8f5d-4kx2p   1/1     Running   0          12m
notes-6d9c7b8f5d-9zq7w   1/1     Running   0          12m
postgres-0               1/1     Running   0          40m
```

**Как читать вывод:** `kind-notes` значит контекст верный (иначе ты сломаешь чужой кластер). У всех подов `READY 1/1` и `STATUS Running`: это норма, с которой будем сравнивать. Имена подов у тебя будут другие. Дальше `<под>` означает «подставь своё имя».

### Задание 1. Три статуса за пять минут

**Цель:** вызвать три типовые поломки и по каждой пройти алгоритм.

**Предскажи:** если в Deployment написать несуществующий тег образа, что увидит пользователь сайта: ошибки или работающий сайт (у Deployment `maxUnavailable: 0`)?

<details markdown="1">
<summary>Ответ</summary>

Сайт продолжит работать. Новый под застрянет в `ImagePullBackOff`, но RollingUpdate не гасит старые поды, пока новый не стал Ready.

</details>

**Шаги:**

1. Поломка A: несуществующий тег образа. `kubectl set image deployment/notes notes=<образ>` меняет образ контейнера `notes` (имя контейнера до знака равенства); `grep -A2 'Failed'` печатает строки с `Failed` и две следующие; `rollout undo` откатывает:

   ```bash
   kubectl set image deployment/notes notes=ghcr.io/<github-user>/notes:9.9.9 -n notes
   kubectl get pods -n notes
   kubectl describe pod -n notes -l app.kubernetes.io/name=notes | grep -A2 'Failed'
   kubectl rollout undo deployment/notes -n notes
   ```

2. Поломка B: слишком большие requests. `kubectl set resources` меняет ресурсы контейнеров; limits задаём тоже, иначе API отклонит requests больше limits; `--field-selector reason=FailedScheduling` оставляет события только нужного вида:

   ```bash
   kubectl set resources deployment/notes -n notes \
     --requests=cpu=64,memory=512Gi --limits=cpu=64,memory=512Gi
   kubectl get pods -n notes
   kubectl get events -n notes --field-selector reason=FailedScheduling | tail -2
   kubectl rollout undo deployment/notes -n notes
   ```

3. Поломка C: ключ, которого нет в Secret. `patch` вносит правку из JSON; список `env` сливается по имени, поэтому существующие переменные остаются. `grep -B1 -A3` печатает строки вокруг совпадения, `head` обрезает вывод:

   ```bash
   kubectl patch deployment notes -n notes -p '{"spec":{"template":{"spec":{"containers":[{"name":"notes","env":[{"name":"X","valueFrom":{"secretKeyRef":{"name":"notes-db","key":"NO_SUCH_KEY"}}}]}]}}}}'
   kubectl get pods -n notes
   kubectl describe pod -n notes -l app.kubernetes.io/name=notes | grep -B1 -A3 'NO_SUCH_KEY' | head
   kubectl rollout undo deployment/notes -n notes
   ```

4. Выкатка с плохим тегом под защитой. `--rollback-on-failure` откатит релиз сам, если поды не станут Ready за `--timeout`; `helm history` покажет, что произошло. Укажи путь к чарту и значения, которыми ты ставил релиз в уроке 5.9:

   ```bash
   helm upgrade notes ./helm/notes -n notes --reuse-values --set image.tag=9.9.9 --rollback-on-failure --timeout 2m --force-conflicts
   helm history notes -n notes
   kubectl get pods -n notes
   ```

   Через две минуты Helm напечатает ошибку и вернёт прошлую ревизию (формат примерный): в `helm history` появится ревизия `failed` и следующая с описанием отката, а старые поды всё время оставались `1/1`.

Между поломками дожидайся `kubectl rollout status deployment/notes -n notes`, чтобы состояние вернулось к норме.

**Что должно получиться** (формат примерный: числа, хеши и тексты событий зависят от версий и кластера):

```text
NAME                     READY   STATUS             RESTARTS   AGE
notes-5f7d8b6c94-x2v8m   0/1     ImagePullBackOff   0          20s
```

```text
Warning  Failed  kubelet  Failed to pull image "ghcr.io/<github-user>/notes:9.9.9": ... not found
```

```text
notes-7c6b9d4f8-q5r2s   0/1   Pending   0   15s
0s   Warning   FailedScheduling   pod/notes-7c6b9d4f8-q5r2s   0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 Insufficient cpu, 2 Insufficient memory. preemption: 0/3 nodes are available: 1 Preemption is not helpful for scheduling, 2 No preemption victims found for incoming pod.
```

```text
notes-8b5c7d9f6-m4n7p   0/1   CreateContainerConfigError   0   10s
Error: couldn't find key NO_SUCH_KEY in Secret notes/notes-db
```

**Как читать вывод:** в каждом случае новый под `0/1` и в «плохом» статусе, а старые остались `1/1`. Первый блок: `not found` в событии `Failed` значит, что такого тега нет в реестре (для доступа было бы `unauthorized`). Второй: `Pending` и `FailedScheduling` со списком «нет узлов»: число узлов в кластере kind у тебя может быть другим. Третий: статус сам называет причину, а `describe` показывает, какой ключ и в каком Secret.

**Объясни себе:**

- Какой статус у какой стадии: скачивание, размещение, создание контейнера?
- Почему в случаях A, B, C не помогла бы команда `kubectl logs`?
- Почему старые поды продолжали обслуживать трафик все три раза?

**Типичные ошибки:**

- `error: unable to find container named "notes"`: имя контейнера в `set image` неверное; проверь `kubectl get deploy notes -n notes -o jsonpath='{.spec.template.spec.containers[*].name}'`.
- Пустой вывод `grep`: событие уже стёрлось или ты смотришь не тот под; повтори `kubectl get pods` и возьми новый.
- `The Deployment "notes" is invalid: ... must be less than or equal to cpu limit`: при `set resources` забыт `--limits`.

### Задание 2. CrashLoopBackOff и код выхода

**Цель:** отличить падение приложения от убийства по памяти и научиться пользоваться `--previous`.

**Предскажи:** контейнер падает сразу при старте. Какой ключ нужен, чтобы увидеть ошибку, из-за которой контейнер упал в прошлый раз?

<details markdown="1">
<summary>Ответ</summary>

`--previous` (или `-p`): текущий запуск может ещё не успеть ничего написать, а предыдущий уже записал причину смерти.

</details>

**Шаги:**

1. Подмени команду запуска на несуществующий файл. `--type=json` включает формат правки «операция, путь, значение»; `sleep 45` даёт Kubernetes время перезапустить контейнер:

   ```bash
   kubectl patch deployment notes -n notes --type=json \
     -p='[{"op":"add","path":"/spec/template/spec/containers/0/command","value":["python","/no/such/app.py"]}]'
   sleep 45
   kubectl get pods -n notes
   ```

2. Найди причину. Сначала возьми имя упавшего пода из `get pods` (у него `CrashLoopBackOff`). `logs <под> --previous --tail=3` печатает последние три строки прошлого запуска; `grep -A6 'Last State'` блок `Last State` и шесть строк после:

   ```bash
   kubectl logs <под> -n notes --previous --tail=3
   kubectl describe pod <под> -n notes | grep -A6 'Last State'
   ```

3. Верни как было: `kubectl rollout undo deployment/notes -n notes`.

4. Теперь убийство по памяти. Поставь лимит памяти в 8 МиБ: приложению в покое нужно около 14 МиБ (так измерено в уроке 5.7 через `docker run --memory`), поэтому лимит в 8 МиБ убьёт контейнер, а 20 МиБ мог бы и хватить. Менять надо и `requests`, и `limits`: у чарта requests памяти 64Mi, а API не принимает requests больше limits, поэтому один `limits: 8Mi` будет отклонён. После паузы смотрим `Reason` и код выхода. Логи будут пустыми или короткими, потому что процесс убило ядро, а не он сам упал с ошибкой:

   ```bash
   kubectl patch deployment notes -n notes -p '{"spec":{"template":{"spec":{"containers":[{"name":"notes","resources":{"requests":{"memory":"4Mi"},"limits":{"memory":"8Mi"}}}]}}}}'
   sleep 45
   kubectl get pods -n notes
   kubectl describe pod <упавший-под> -n notes | grep -A6 'Last State'
   kubectl rollout undo deployment/notes -n notes
   ```

**Что должно получиться:**

```text
NAME                     READY   STATUS             RESTARTS      AGE
notes-6d9c7b8f5d-4kx2p   1/1     Running            0             25m
notes-6d9c7b8f5d-9zq7w   1/1     Running            0             25m
notes-6d59f5c7b8-hd9wz   0/1     CrashLoopBackOff   2 (14s ago)   47s
postgres-0               1/1     Running            0             50m
```

```text
python: can't open file '/no/such/app.py': [Errno 2] No such file or directory
    Last State:     Terminated
      Reason:       Error
      Exit Code:    2
```

Для шага 4 (формат примерный):

```text
    Last State:     Terminated
      Reason:       OOMKilled
      Exit Code:    137
```

**Как читать вывод:** `CrashLoopBackOff` и `RESTARTS 2 (14s ago)` показывают: контейнер уже два раза перезапускался, последний раз 14 секунд назад (числа примерные, у тебя будут другими). Причина в первой строке лога: файла нет. `Exit Code: 2` и `Reason: Error` значит ошибка приложения, не память. Старые поды при этом продолжают работать.

**Объясни себе:**

- Чем `Exit Code: 2` принципиально отличается от `137`?
- Почему у `OOMKilled` в логах приложения может не быть ни строчки об ошибке?

**Типичные ошибки:**

- `Error from server (BadRequest): previous terminated container "notes" in pod "..." not found`: контейнер ещё не падал; подожди или убери `--previous`.
- `error: unable to upgrade connection: container not found`: контейнер как раз перезапустился; повтори команду.
- `The Deployment "notes" is invalid: ... must be less than or equal to memory limit` в шаге 4: поправлен только `limits`, а `requests` остался 64Mi. Меняй оба поля.
- В шаге 4 нет `OOMKilled`, под просто `Running`: приложению хватило лимита. Уменьши `limits` ещё (например, до 6Mi, `requests` не больше) и повтори. Границу на твоём кластере я не проверял.

### Задание 3. Под здоров, а сайт не отвечает

**Цель:** пройти путь запроса и найти разрыв на уровне Service.

**Предскажи:** что покажет `kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes` после смены `selector` на `notez` и что при этом будет с подами?

<details markdown="1">
<summary>Ответ</summary>

Список адресов в EndpointSlice станет пустым (`ENDPOINTS <unset>`), поды останутся `Running` и `Ready`, а клиент через Gateway получит ошибку 503.

</details>

**Шаги:**

1. Убедись в норме: `kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes`.
2. Сломай selector. `--type=merge` означает «слей мой JSON с существующим объектом»; в `curl` `-s` без прогресса, `-o /dev/null` без тела, `-w '%{http_code}\n'` только код ответа:

   ```bash
   kubectl patch svc notes -n notes --type=merge -p '{"spec":{"selector":{"app.kubernetes.io/name":"notez"}}}'
   kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes
   kubectl get pods -n notes -l app.kubernetes.io/name=notes
   curl -s -o /dev/null -w '%{http_code}\n' http://notes.lab/
   ```

3. Найди причину сравнением и верни исправление. `-o wide` добавляет в `get svc` колонку `SELECTOR`, `--show-labels` в `get pods` колонку `LABELS`:

   ```bash
   kubectl get svc notes -n notes -o wide
   kubectl get pods -n notes --show-labels | head -3
   kubectl patch svc notes -n notes --type=merge -p '{"spec":{"selector":{"app.kubernetes.io/name":"notes"}}}'
   kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes
   ```

4. Заглянь в сеть изнутри. В образе приложения нет инструментов, поэтому подключи временный контейнер. Команда разобрана выше: `--profile=restricted` нужен из-за PSS `restricted`, без него admission отклонит контейнер. Внутри проверь DNS и пробу:

   ```bash
   kubectl debug -it <под> -n notes --image=busybox:1.37 --target=notes --profile=restricted -- sh
   nslookup db
   wget -qO- 127.0.0.1:8080/healthz
   exit
   ```

   Ожидаемо: `nslookup` печатает адрес пода за Service `db`, `wget` возвращает ответ пробы (формат примерный). Без `--profile=restricted` ты получишь ошибку admission про нарушение политики `restricted`.

Service пришёл из чарта, поэтому следующий `helm upgrade` перезапишет правку `patch`. После проверки верни selector (третья команда выше) или сделай `helm upgrade`.

**Что должно получиться** (формат примерный):

```text
NAME          ADDRESSTYPE   PORTS   ENDPOINTS   AGE
notes-x7k2p   IPv4          8080    <unset>     2h
```

```text
503
```

**Как читать вывод:** `<unset>` в колонке `ENDPOINTS` значит, что Service не нашёл ни одного подходящего пода. Код `503` говорит, что Gateway жив, но пересылать некуда. После исправления в `ENDPOINTS` появятся адреса вида `10.244.x.x,10.244.y.y` (по числу подов).

**Объясни себе:**

- Как связаны `selector` Service и метки подов, и где это видно в выводе?
- Что отличает 503 от 502 в цепочке Gateway, Service, под?

**Типичные ошибки:**

- `curl: (6) Could not resolve host: notes.lab`: нет записи в `/etc/hosts`; добавь `127.0.0.1 notes.lab`.
- `Error from server (NotFound): services "notes" not found`: не тот namespace; добавь `-n notes`.

### Задание 4. Шаг проекта: runbook `docs/runbooks/k8s-triage.md`

**Цель:** закрепить алгоритм документом, который откроет дежурный в ночь инцидента.

**Предскажи:** какая строка в таком документе должна стоять первой: «как искать причину» или «как вернуть сервис»?

<details markdown="1">
<summary>Ответ</summary>

«Как вернуть сервис»: если сбой начался после выкатки, сначала откат, потом разбор.

</details>

**Шаги:**

1. Создай файл. `mkdir -p` создаёт каталог вместе с родителями; `cat > файл <<'EOF' ... EOF` записывает всё до строки `EOF` в файл, а кавычки вокруг `EOF` не дают оболочке трогать `$` и обратные кавычки внутри. Команды в блоке сразу под этим списком: выполни их там и вернись ко второму шагу.

```bash
mkdir -p ~/notes/docs/runbooks
cat > ~/notes/docs/runbooks/k8s-triage.md <<'EOF'
# Runbook: под или сервис «Заметок» не работает

Контекст `kind-notes`, namespace `notes`. Сначала откат, потом причина.

Первая команда всегда: `kubectl config current-context` (должно быть `kind-notes`).

## 0. Началось после выкатки?

- `helm history notes -n notes`, затем `helm rollback notes <ревизия> -n notes`.
- Проверка: `kubectl rollout status deployment/notes -n notes`.
- Релиз завис в `pending-upgrade`: убедись, что `helm` и CI не работают, откатись на последнюю `deployed`.

## 1. Статус

- `kubectl get pods -n notes -o wide`
- Pending: события `FailedScheduling` (requests, taint, PVC).
- ImagePullBackOff: имя и тег образа, доступ к реестру.
- CreateContainerConfigError: ключ в Secret или ConfigMap.
- CrashLoopBackOff: шаг 3, код выхода.
- Running, но 0/1 Ready: путь readiness-пробы и зависимость (БД).

## 2. События

- `kubectl get events -n notes --sort-by=.metadata.creationTimestamp`
- `kubectl describe pod <под> -n notes` (блок Events в конце).

## 3. Логи и код выхода

- `kubectl logs <под> -n notes --previous`
- 1 или 2: ошибка приложения. 137: OOMKilled или kill по liveness. 143: штатная остановка.

## 4. Сеть

- `kubectl get endpointslices -n notes`: пустой список адресов значит selector или нет Ready-подов.
- `kubectl port-forward svc/notes 8080:8080 -n notes`, затем `curl -i http://127.0.0.1:8080/readyz`.
- `kubectl get gateway,httproute -n notes`: условия Accepted и Programmed.
- `kubectl get networkpolicy -n notes`: не режет ли политика DNS или порт 5432.
- В поде без инструментов: `kubectl debug -it <под> -n notes --image=busybox:1.37 --target=notes --profile=restricted -- sh`.

## 5. Когда звать старшего

- 15 минут прошло, причину не нашёл.
- Затронуты данные Postgres (под `postgres-0`, том, бэкап).
- Сбой повторился после отката.
- Сервис недоступен больше 10 минут после отката.
EOF
```

2. Проверь файл и добавь в git. `wc -l` считает строки, `git add` и `git commit` сохраняют файл в истории:

   ```bash
   wc -l ~/notes/docs/runbooks/k8s-triage.md
   cd ~/notes && git add docs/runbooks/k8s-triage.md && git commit -m "docs: runbook k8s-triage"
   ```

**Что должно получиться** (формат примерный: путь, хеш коммита и число строк у тебя будут свои):

```text
45 /home/user/notes/docs/runbooks/k8s-triage.md
[main 3f2a1c7] docs: runbook k8s-triage
 1 file changed, 45 insertions(+)
```

**Как читать вывод:** первая строка это число строк файла и его путь, вторая имя ветки и короткий хеш коммита, третья сколько строк добавлено. Если в файле пусто, ищи проблему в `EOF`.

Чарт `helm/notes` (версия 0.2.0) и `k8s/base/` не меняются. Эталон: `project/notes/docs/runbooks/k8s-triage.md` в [репозитории курса](https://github.com/distinguished-sre/learning/tree/main/devops/project/notes/docs/runbooks).

**Объясни себе:**

- Чем runbook помогает уставшему человеку в три часа ночи, чего не даёт память?
- Что в нём нужно поправить после первого настоящего инцидента?

**Типичные ошибки:**

- `fatal: not a git repository (or any of the parent directories): .git`: команда `git` запущена вне `~/notes`; выполни `cd ~/notes`.
- Пустой файл или `EOF: command not found`: закрывающий `EOF` должен стоять в начале строки без пробелов.

> Нейросеть не видит твой кластер: каждую её команду из runbook выполни сам на тестовом поде и сверь с выводом.
{: .ai}

## Сломай и почини

Теперь без подсказок. Скрипт применит одну из поломок, знакомых по урокам 5.x. Скачай скрипт, сверь контрольную сумму и запусти сценарий. Пока не попробовал найти причину сам, скрипт не читай, но после решения прочти его обязательно: так видно, как именно сделана поломка. Запускай без `sudo`, нужны релиз из урока 5.9 и Service из урока 5.3.

```bash
curl -fsSL -o /tmp/break-5.13.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.13/break.sh
echo "c3b83dc15fab1fba2bb99c72141197ba16bf5d526f87b8ddc63d2dd34e4782a8  /tmp/break-5.13.sh" | sha256sum -c -
bash /tmp/break-5.13.sh random
```

Если `sha256sum -c` печатает не `OK`, скрипт не запускай. На macOS вместо `sha256sum` используй `shasum -a 256 -c -`.

Сам скрипт в этом уроке на кластере не запускался: он проверен только `shellcheck` и чтением, поэтому текст разбора ниже описывает задуманные поломки. Скрипт печатает только «поломка применена». Засеки время. Задача решена, когда все поды `Ready`, а `curl http://notes.lab/readyz` отвечает `200`. Номера 1-5 запускают конкретную поломку. Вернуть как было: `bash /tmp/break-5.13.sh fix`.

### Симптом

Сайт `notes.lab` отвечает ошибкой или не отвечает, а состояние подов ты не знаешь. Запиши симптом одной строкой: код ответа, статус подов, время начала.

### Гипотезы

Составь список из 3-4 вариантов, прежде чем что-то менять:

1. Образ или тег не тот (`ImagePullBackOff`).
2. Под не размещается или не создаётся (`Pending`, `CreateContainerConfigError`).
3. Приложение падает (`CrashLoopBackOff`: конфиг, команда, память).
4. Под жив, но Service или пробы его не видят (пустой EndpointSlice, `0/1 Ready`).

### Проверки

Иди по алгоритму, каждый шаг вычёркивает часть гипотез:

```bash
kubectl get pods -n notes -o wide
kubectl get events -n notes --sort-by=.metadata.creationTimestamp | tail -15
kubectl describe pod -n notes '<проблемный-под>' | tail -25
kubectl logs -n notes '<проблемный-под>' --previous --tail=20
kubectl get endpointslices -n notes
kubectl get svc notes -n notes -o wide
```

### Исправление

Сначала попробуй найти и исправить сам. Если завис более 10 минут, откат: `helm rollback notes <ревизия> -n notes` или `kubectl rollout undo deployment/notes -n notes`. Сломанный Service откатом Deployment не лечится, там правка selector. Разбор поломок скрипта:

<details markdown="1">
<summary>Разбор сценариев</summary>

1. **Неверный образ.** `ImagePullBackOff`, в событиях `Failed to pull image ... not found`. Исправление: вернуть верный тег (`helm upgrade` или `kubectl rollout undo`). Старые поды работают, сайт отвечает.
2. **Нет ключа в Secret.** `CreateContainerConfigError`, `couldn't find key NO_SUCH_KEY`. Исправление: убрать лишнюю переменную `BREAK_X` (`kubectl -n notes set env deploy/notes BREAK_X-`) или добавить ключ в Secret.
3. **Пустой EndpointSlice.** Поды здоровы, `ENDPOINTS <unset>`, сайт отвечает 503. Исправление: selector Service равен меткам подов (`app.kubernetes.io/name: notes`).
4. **Падает приложение.** `CrashLoopBackOff`, `Exit Code: 2`, причина в `logs --previous`: не найден `/no/such/app.py`. Исправление: убрать переопределённую `command`.
5. **Проба.** `Running`, `0/1 Ready`, в событиях `Readiness probe failed ... 404`. Исправление: путь пробы `/readyz`, порт 8080.

Контроль: все поды `Ready`, `kubectl get endpointslices -n notes` показывает адреса, `curl -s -o /dev/null -w '%{http_code}\n' http://notes.lab/readyz` печатает `200`.

</details>

## ИИ в помощь

Нейросеть хорошо расшифровывает `describe pod` и коды выхода, но не видит твой кластер и может пойти по неверной стадии. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** определить стадию и причину.

```text
Я учу Kubernetes. Под не работает. Вот вывод kubectl get pods и kubectl describe pod (блоки State, Last State, Events):
<вставь вывод>
Скажи, на какой стадии остановился под, какая причина вероятнее всего и какую одну команду выполнить дальше.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей статусов из урока: стадия должна совпадать с `STATUS`, а код выхода с причиной. Типичная ошибка: советует смотреть логи у пода, который не стартовал.

**Задача:** найти, где обрывается путь запроса.

```text
Поды Running и Ready, но сайт отвечает 503. Вот вывод kubectl get endpointslices, get svc -o wide, get pods --show-labels:
<вставь вывод>
Пройди по пути запроса от Gateway до пода и скажи, на каком звене обрыв.
```
{: .wrap}

**Проверь ответ:** сравни selector Service и метки подов сам и проверь `EndpointSlice`. Типичная ошибка: объяснение про нехватку реплик вместо проверки меток.

**Задача:** составить runbook.

```text
Составь короткий runbook для дежурного по статусам Pending, ImagePullBackOff и CrashLoopBackOff:
симптом, первые команды, развилки по коду выхода, когда эскалировать, как откатить.
```
{: .wrap}

**Проверь ответ:** убедись, что есть условия эскалации и откат, а команды выполняются у тебя без правок. Типичная ошибка: начинать с `kubectl delete pod`.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Под (pod) | минимальная единица запуска: один или несколько контейнеров с общей сетью |
| Планировщик (scheduler) | компонент, который выбирает узел для нового пода |
| Kubelet | агент на узле: готовит тома и конфиг, запускает и перезапускает контейнеры |
| Узел (node) | машина кластера, на которой работают поды |
| Событие (event) | короткая запись «что случилось с объектом», живёт около часа |
| Requests | гарантированный минимум CPU и памяти, по нему планировщик выбирает узел |
| Taint | пометка узла «сюда не ставить поды без разрешения» |
| `nodeSelector` | требование «поставить под только на узлы с такой меткой» |
| PVC | запрос пода на постоянный диск |
| `Pending` | под создан, но не размещён на узле |
| `ImagePullBackOff` | образ не скачивается, kubelet повторяет с растущей паузой |
| `CreateContainerConfigError` | контейнер не создан из-за ошибки в конфигурации (ключ, ConfigMap) |
| `CrashLoopBackOff` | контейнер повторно падает, паузы между запусками растут до 5 минут |
| Код выхода (exit code) | число, с которым завершился процесс: 0 штатно, иначе ошибка |
| SIGKILL, SIGTERM | сигналы завершения: жёсткий (нельзя перехватить, код 137) и мягкий (код 143) |
| `OOMKilled` | процесс убит за превышение лимита памяти |
| Readiness-проба | проверка «готов ли под принимать трафик», при провале под исключается из Service |
| Liveness-проба | проверка «жив ли процесс», при провале контейнер перезапускают |
| Selector | отбор объектов по меткам: так Service находит свои поды |
| EndpointSlice | список адресов Ready-подов, которые нашёл Service (старый объект Endpoints устарел) |
| `port-forward` | проброс порта с твоей машины в под или Service в обход Gateway |
| Ревизия Helm | номер версии релиза, каждый `helm upgrade` создаёт новую |
| Ephemeral-контейнер | временный контейнер с инструментами, подключаемый к работающему поду |
| Finalizer | запись в объекте «перед удалением сделай уборку»; пока её не снимут, объект остаётся в `Terminating` |
| Grace period | время между `SIGTERM` и `SIGKILL` при удалении пода, по умолчанию 30 секунд |
| `Evicted` | под выселен с узла из-за нехватки памяти или диска |
| Runbook | короткая инструкция для дежурного: что делать, когда случилось X |
| Контекст (context) | Запись в `~/.kube/config`: в какой кластер и под каким пользователем идут команды `kubectl` |
| `-n` и `-A` | Флаги `kubectl`: указать namespace / искать во всех namespace |
| `--rollback-on-failure` | Флаг Helm 4: при неудачной выкатке вернуть прошлую рабочую ревизию (раньше `--atomic`) |
| `--wait` | Флаг Helm: ждать, пока поды станут Ready, прежде чем считать выкатку успешной |
| Алерт (alert) | Автоматическое сообщение мониторинга о том, что что-то сломалось |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- Проверено командами: `shellcheck` для `break.sh` без замечаний (скрипт на кластере не запускался).
- Не прогонялось: кластер kind не запускался, поэтому задания с OOMKilled, `kubectl debug` и `--rollback-on-failure` не выполнялись. Вывод `kubectl`, `describe`, события и коды ответов написаны по документации Kubernetes и в примерном формате; сам шаг с лимитом 8Mi на кластере не выполнялся (расход памяти около 14Mi проверен только в `docker run --memory` для урока 5.7); хеши, возраст и число узлов у тебя будут другими.
- kind: v0.33.0
- kubectl: 1.37.1, Kubernetes (образ узла kindest/node): 1.36.4
- Helm: v4.3.0 (флаг `--rollback-on-failure` есть в Helm 4; `--atomic` устарел)
- Envoy Gateway: v1.9.2
- PostgreSQL: 18
- Python (образ приложения): 3.13
- Образ приложения «Заметки»: 0.4.1, chart 0.2.0
- busybox (для отладки): 1.37

## Итог урока: ты умеешь

- [ ] умею по статусу пода определить стадию, на которой он остановился
- [ ] умею читать события и блок `Events` в `kubectl describe`
- [ ] умею отличать ошибку приложения (код 1 или 2) от `OOMKilled` (код 137) и получать логи упавшего запуска через `--previous`
- [ ] умею найти пустой EndpointSlice и сравнить `selector` с метками подов
- [ ] умею пройти путь запроса Gateway, Service, EndpointSlice, под и найти разрыв
- [ ] умею подключить ephemeral-контейнер через `kubectl debug` в namespace с PSS `restricted`
- [ ] умею откатить релиз (`helm rollback`, `rollout undo`) раньше, чем найду причину
- [ ] умею оформить алгоритм разбора в runbook `docs/runbooks/k8s-triage.md`

**Дальше:** [Тема 6: Облако](../06-cloud/index.md)
