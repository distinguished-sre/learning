---
layout: lesson
title: "Service mesh: Istio ambient"
topic: 8
lesson: "8.10"
time: "3.5 ч"
---

## Зачем это нужно

В кластере десятки сервисов, и каждая команда пишет по-своему: один шифрует трафик, другой нет, у третьего нет таймаутов, а кому куда разрешено ходить, никто не помнит. Вот сервис без всякой защиты:

```text
$ curl http://notes.notes:8080/notes        # из любого пода кластера
[{"id":1,"text":"купить молоко"}]
```

Ответ получил любой, кто спросил: сервис не проверяет, кто ты, а трафик идёт открытым текстом. Закрыть это можно в коде каждого сервиса, а можно один раз для всех. Сервисная сетка (service mesh) выносит шифрование, проверку «кто ты» и телеметрию (метрики и журналы о трафике) из кода в инфраструктуру. Приложение не меняется, а правила одни на всех. Цена: лишние компоненты, ресурсы и новый класс поломок.

На собеседованиях спрашивают именно это: что даёт mesh, чем ambient отличается от sidecar и что делать, когда после включения политики сервис отвечает 503 (сервис недоступен, [урок 2.4](../02-network/04-http.md)).

Шаг проекта: ставим Istio 1.31.1 (самая распространённая реализация mesh) в режиме ambient, включаем в него namespace `notes`, ограничиваем доступ к приложению политикой AuthorizationPolicy (список, кому можно), добавляем waypoint (отдельный прокси для разбора HTTP) с таймаутом и retry (повтором запроса). В конце урока Istio снимаем: для двух сервисов mesh избыточна, но как она работает и когда нужна, ты будешь знать.

## Что нужно знать

- [Урок 5.3: Service и DNS](../05-kubernetes/03-services-dns.md): Service (постоянный адрес для набора подов) и endpoints (список адресов готовых подов). К ним привязывается вся сетка.
- [Урок 5.4: Ingress и Gateway API](../05-kubernetes/04-ingress-gateway.md): Gateway, HTTPRoute и Envoy Gateway остаются входом в кластер.
- [Урок 5.12: безопасность кластера](../05-kubernetes/12-k8s-security.md): ServiceAccount (учётная запись пода), NetworkPolicy (файрвол между подами) и PSS `restricted` (Pod Security Standards, набор правил, какие небезопасные настройки под запрещены) в namespace `notes` (в уроке дальше «ns» это сокращение от namespace).
- [Урок 2.6: TLS](../02-network/06-tls.md): сертификаты, доверие и что такое взаимная проверка (mTLS): шифрованное соединение, где обе стороны показывают друг другу сертификат, как два сотрудника с пропусками. Ниже коротко напомню.
- [Урок 8.9: мониторинг в Kubernetes](09-k8s-monitoring.md): Prometheus в ns `monitoring` продолжает собирать метрики приложения.

## Картина целиком

Каждый под получает сертификат с личностью, а трафик между подами идёт через прокси (программу-посредника), который шифрует его и проверяет личность. В режиме sidecar прокси сидит в каждом поде, в режиме ambient на каждом узле. Мы ставим ambient.

```mermaid
flowchart TD
    %% look app: A B C CP | net: Z1 Z2
    CP["istiod (control plane)<br>выдаёт сертификаты, раздаёт правила"]
    subgraph U1["Узел 1"]
        A["под A"] --> Z1["ztunnel<br>шифрует, проверяет"]
        B["под B"] --> Z1
    end
    subgraph U2["Узел 2"]
        Z2["ztunnel<br>расшифровывает"] --> C["под C"]
    end
    CP --> Z1
    CP --> Z2
    Z1 ==>|"HBONE, mTLS"| Z2
    W["waypoint (Envoy), по желанию<br>смотрит в HTTP: путь, метод, таймаут, retry"] -.-> Z2
```

Ztunnel это тот самый прокси на узле, сплошная жирная стрелка HBONE это шифрованный туннель между узлами, а пунктиром показан waypoint, который нужен только для разбора HTTP.

## Теория

### Проблема: как сделать сервисы безопасными, не переписывая их

Сервис `notes` ходит в PostgreSQL, а Prometheus ходит в `notes`. По умолчанию любой под может обратиться к любому другому, и трафик идёт открытым текстом. Кто попал в один под, тот видит соседей. Вшить шифрование и проверку личности в каждый сервис можно, но на Go, Python и Java выйдут три реализации с тремя наборами багов.

Сервисная сетка решает это прокси на пути каждого соединения, и состоит она из двух частей:

1. **Управляющая часть** (control plane): хранит правила, выдаёт сертификаты и раздаёт настройки прокси. В Istio это программа `istiod`.
2. **Часть данных** (data plane): прокси, через которые реально идёт трафик.

Приложение по-прежнему открывает соединение на `notes:8080` и ничего не знает о перехвате. Без сетки `notes` видит только IP соседа, а он меняется при каждом перезапуске. С сеткой тот же `curl` идёт шифрованным, и `notes` знает точное имя клиента, например `mesh-lab/curl-ok`.

Без правок кода ты получаешь шифрование и личность (mTLS), авторизацию («сервис A может вызывать только `GET /notes` сервиса B»), метрики и трейсы между сервисами ([урок 8.8](08-tracing.md)), таймауты и повторы. А SQL-инъекцию, проверку прав пользователя внутри приложения и NetworkPolicy сетка не заменяет. Это ещё один слой, который надо эксплуатировать.

> **Прикинь сам:** назови две вещи, которые mesh делает без изменения кода, и одну, которую не сделает.
{: .predict}

Делает: шифрует трафик между подами и ограничивает, кто с кем общается. Не сделает: не исправит ошибку в бизнес-логике.

> **Главное:** mesh выносит шифрование и проверку личности из кода приложения в инфраструктуру.
{: .key}

### Прокси: посредник, через которого идёт трафик

**Прокси** (proxy) это программа, которая принимает соединение от клиента и сама открывает второе к серверу. Оба не замечают подмены, а посредник видит трафик и может его проверить, записать или зашифровать. Такого ты уже встречал: nginx как reverse proxy в [уроке 2.5](../02-network/05-nginx.md).

**Envoy** это прокси, написанный специально для сетей с множеством сервисов: шифрует, повторяет запросы, считает метрики и меняет настройки без перезапуска. Он лежит в основе и Istio, и Envoy Gateway из [урока 5.4](../05-kubernetes/04-ingress-gateway.md). Один прокси добавляет доли или единицы миллисекунд, но в длинной цепочке сервисов они копятся.

> **Главное:** прокси стоит на пути запроса и может проверить, записать или зашифровать его, пока приложение ничего не знает.
{: .key}

### mTLS и identity: шифрование плюс паспорт

Можно надёжно зашифровать разговор с мошенником, поэтому одного шифрования мало. Обычный TLS ([урок 2.6](../02-network/06-tls.md)) проверяет только сервер: клиент видит по сертификату, что это нужный сайт. mTLS (mutual TLS, взаимный TLS) проверяет обе стороны, и делают это прокси при каждом соединении.

Личность (identity) рабочей нагрузки это её ServiceAccount (учётная запись пода, [урок 5.12](../05-kubernetes/12-k8s-security.md)). `istiod` выдаёт сертификат (цифровой документ, подтверждающий имя), где личность записана в формате SPIFFE: `spiffe://cluster.local/ns/notes/sa/notes`. Здесь `cluster.local` это trust domain (домен доверия, под которым istiod подписывает сертификаты), `ns/notes` namespace, `sa/notes` ServiceAccount. Личность привязана к ServiceAccount, а не к поду: поды с одним ServiceAccount получают одну и ту же.

Поэтому правила в mesh пишут по личности, а не по IP. IP меняется при каждом перезапуске и подделывается, а личность постоянна и подтверждена сертификатом. Политика может пустить `curl-ok` и не пустить `curl-bad` из того же namespace.

Осторожно: сам по себе Istio шифрует не всё. Режим по умолчанию PERMISSIVE принимает и шифрованный, и обычный трафик, а строгий STRICT включают отдельно.

> **Главное:** mTLS шифрует разговор и проверяет личность обеих сторон, а не только сервера.
{: .key}

### Как под получает сертификат: жизнь личности

Что мешает чужому поду назваться `notes`? Токен ServiceAccount: маленький файл, который Kubernetes подписывает и кладёт в под, чтобы подтвердить, от чьего имени тот работает. Это паспорт пода.

```mermaid
sequenceDiagram
    %% look app: Z I K | ok: #4
    participant Z as ztunnel узла
    participant I as istiod
    participant K as API Kubernetes
    Z->>I: токен ServiceAccount: я под с ServiceAccount notes
    I->>K: проверить токен
    K-->>I: токен настоящий
    I-->>Z: сертификат с личностью spiffe://cluster.local/ns/notes/sa/notes
    Note over Z: срок около суток, ztunnel сам идёт за новым
```

На схеме упрощение. В режиме sidecar прокси предъявляет токен самого пода. В ambient ztunnel предъявляет свой токен и запрашивает сертификаты от имени подов своего узла. В обоих случаях чужую личность не получить: под `evil` с ServiceAccount `evil` получит сертификат только с `sa/evil`, и политика, пускающая `sa/notes`, ему откажет.

Сертификат живёт около суток и продлевается сам, примерно на середине срока. Руками ты ничего не делаешь, а украденный сертификат скоро бесполезен.

> **Главное:** `istiod` выдаёт сертификат на основе токена ServiceAccount, срок около суток, продление автоматическое.
{: .key}

> **Проверь понимание:** `istiod` недоступен два часа. Перестанет ли работать трафик между подами?

<details markdown="1">
<summary>Ответ</summary>

Скорее всего, нет: действующие сертификаты продолжают работать. Новые поды сертификат не получат, а если простой дольше срока жизни, старые истекут и соединения начнут падать.

</details>

### Sidecar и ambient: где стоит прокси

Классический режим sidecar («прицеп») добавляет в каждый под второй контейнер с Envoy. За это платят памятью и процессором на каждый под, перезапуском всех подов при обновлении сетки, а ещё прицеп может мешать старту приложения и завершению Job.

Ambient убирает прицепы и делит работу на два слоя:

- **ztunnel** (zero-trust tunnel: никому внутри сети не верят на слово) работает на каждом узле как DaemonSet ([урок 5.8](../05-kubernetes/08-jobs-cronjob-daemonset.md)). Он шифрует соединения, проверяет личность и применяет простые правила: кто, откуда, на какой порт. Друг с другом ztunnel говорят по HBONE (HTTP-Based Overlay Network Environment) на порту 15008: настоящий трафик упакован внутрь шифрованного соединения.
- **waypoint** это необязательный Envoy, отдельный Deployment на namespace или сервис. Он нужен, когда важно содержимое HTTP: пути, методы, заголовки, таймауты, retry.

Уровни здесь такие ([урок 2.2](../02-network/02-ports-tcp-ssh.md), «Уровни сети»): L4 видит адреса и порты, L7 видит содержимое HTTP. Отсюда главное правило ambient: L4 (mTLS, политика по личности и порту) даёт ztunnel, а L7 (метод, путь, retry, таймаут) только waypoint.

Для 30 подов sidecar это 30 дополнительных Envoy, порядка 1,5-3 ГБ памяти, а ambient это по одному ztunnel на узел плюс waypoint там, где он нужен. Подключают под меткой на namespace `istio.io/dataplane-mode=ambient`, и перезапускать его не нужно.

> **Прикинь сам:** политика запрещает `DELETE /notes/1`, а waypoint не создан. Сработает ли она?
{: .predict}

Как задумано, нет: метод и путь это L7, а ztunnel понимает только L4. Если правило «разрешить только `GET`» привязать к ztunnel через `selector`, то по документации Istio он перестрахуется и срежет весь подходящий трафик, включая `GET`. L7-политики привязывают к waypoint через `targetRefs`. Точное поведение зависит от версии.

> **Главное:** sidecar это прокси в каждом поде, ambient это ztunnel на узле, а L7 даёт только waypoint.
{: .key}

### Из чего состоит Istio ambient

В namespace `istio-system` появляются три компонента, и при поломке смотреть надо в них:

| Компонент | Тип | Роль |
|---|---|---|
| `istiod` | Deployment | управляющая часть: раздаёт конфигурацию, выдаёт сертификаты |
| `ztunnel` | DaemonSet | шифрование и L4-политики на каждом узле |
| `istio-cni-node` | DaemonSet | перенаправляет трафик подов в ztunnel |

CNI (Container Network Interface) это плагин, который настраивает сеть подов. `istio-cni-node` добавляет к ней правило «трафик этого пода сначала в ztunnel». DaemonSet нужен обоим, потому что они должны быть рядом с подами. `istiod` же хватает одной-двух копий на кластер. Установка не перезапускает поды приложения и не добавляет в них контейнеров.

```mermaid
flowchart LR
    %% look user: K | net: Z1 Z2 W | app: S
    K["Клиент"] --> Z1["ztunnel узла 1<br>шифрует, ставит личность"]
    Z1 -->|"HBONE :15008"| W["waypoint, если есть"]
    W --> Z2["ztunnel узла 2<br>проверяет AuthorizationPolicy"]
    Z1 -.->|"если waypoint нет"| Z2
    Z2 --> S["Сервер"]
```

> **Прикинь сам:** в кластере 3 узла. Сколько подов `ztunnel` и `istiod` ты увидишь?
{: .predict}

Три `ztunnel`, по одному на узел, и обычно один-два `istiod`.

> **Главное:** `istiod` это Deployment, а `ztunnel` и `istio-cni-node` это DaemonSet по одному на узел.
{: .key}

### AuthorizationPolicy: разрешить, только перечисленное

Кого пускать, решает объект `AuthorizationPolicy`. Пока у нагрузки нет ни одной политики, разрешено всё. Появилась хотя бы одна с `action: ALLOW`, и разрешено только перечисленное. Значит, первая политика не добавляет право, а сужает доступ.

В политике `selector` выбирает нагрузку по меткам (пары «ключ=значение», [урок 5.2](../05-kubernetes/02-pods-deployments.md)), `from.source` говорит кто (namespace или личность `principals`), а `to.operation` куда (порт, а при waypoint ещё метод и путь). Записи внутри `from` объединяются по «или».

В задании 3 перечислены вход (`envoy-gateway-system`), Prometheus (`monitoring`), клиент `curl-ok` и будущий waypoint, все только на порт 8080. Клиент `curl-bad` получит обрыв: `curl: (56) Recv failure: Connection reset by peer`. Почему не HTTP 403: ztunnel работает на L4, HTTP не понимает и просто закрывает соединение. С `-w '%{http_code}'` это выглядит как `000`, а в логах «Заметок» отказа нет.

Самая частая ошибка: описали одного клиента и забыли мониторинг и вход. Без строки про вход снаружи придёт 503 от Envoy Gateway с текстом `upstream connect error or disconnect/reset before headers`: он не смог соединиться с `notes`.

> **Главное:** первая политика ALLOW закрывает всё неперечисленное, а отказ выглядит как обрыв соединения.
{: .key}

> **Проверь понимание:** в namespace появилась ALLOW-политика на сервис A, и сервис B перестал до него доставать. Почему и как проверить?

<details markdown="1">
<summary>Ответ</summary>

B не попал в список. Посмотри `kubectl get authorizationpolicy -A` и сравни ServiceAccount и namespace клиента с `from.source` политики.

</details>

### Таймауты и retry: почему повторять запросы опасно

Запрос может зависнуть или получить 503 из-за временного сбоя. Waypoint умеет ограничить ожидание (таймаут) и повторить запрос (retry): в HTTPRoute это `timeouts.request` и `retry`. Если таймаут 2 секунды, а сервис отвечает за 5, клиент на второй секунде получит 504 (Gateway Timeout).

Повторять можно только идемпотентные запросы, у которых повтор даёт тот же результат, что один раз. `GET` просто читает, а `POST /notes` создаст вторую заметку, как двойное нажатие «оплатить». Особенно коварно, когда запрос обработался, а потерялся только ответ.

Вторая опасность в умножении. Приложение делает до 3 попыток, и mesh на каждую ещё до 3: один вызов превращается в 9 запросов к упавшему сервису. Нагрузка растёт именно тогда, когда ему плохо, и это называется retry storm (шторм повторов).

<div class="viz" data-viz="chart" data-level="danger" data-focus="Два уровня 3 на 3" data-type="bar" data-x="Один уровень,Два уровня 3 на 3" data-series='[{"name":"Запросов к упавшему сервису от одного вызова","values":[3,9],"unit":"шт"}]' data-x-label="Где настроен retry" data-y-label="Запросов" data-unit="шт" data-explain="Две настройки повторов перемножились: 9 запросов вместо 3. Приложение делает до 3 попыток и mesh на каждую ещё до 3: 3 умножить на 3 даёт 9 запросов от одного вызова, и нагрузка растёт именно тогда, когда сервису плохо."></div>

Поэтому retry настраивают на одном уровне, с лимитом попыток и паузой ([урок 8.11](11-reliability-patterns-burn-rate.md)).

> **Главное:** повторять можно только идемпотентные запросы и на одном уровне, иначе вырастет retry storm.
{: .key}

### Как подключить namespace: метки и постепенное включение

Включать сетку сразу на весь кластер рискованно, поэтому её включают по namespace метками, без правок манифестов приложения:

- `istio.io/dataplane-mode=ambient`: трафик подов идёт через ztunnel;
- `istio.io/use-waypoint=<имя>`: трафик сервисов идёт ещё и через waypoint.

Откат это `kubectl label namespace notes istio.io/dataplane-mode-` (минус удаляет метку). Поды не перезапускают ни при включении, ни при откате, но открытые долгие соединения остаются как были. Без установленного Istio метка ничего не делает: шифрует не она, а ztunnel.

Есть ловушка с клиентами вне mesh. У них нет сертификата, а значит и личности. Пока политик нет, PERMISSIVE их пускает. Но правило ALLOW «namespace `envoy-gateway-system`» не сработает, если вход не в mesh. Поэтому в задании 2 подключаем всех участников: приложение, клиентов, вход и мониторинг.

> **Главное:** namespace подключают меткой `istio.io/dataplane-mode=ambient`, перезапускать поды не нужно.
{: .key}

> **Проверь понимание:** ты включил `notes` в ambient, а `istioctl ztunnel-config workload` показывает `TCP`. Назови две возможные причины.

<details markdown="1">
<summary>Ответ</summary>

Метка не на том namespace или с опечаткой, либо `istio-cni-node` не отработал на узле (`kubectl -n istio-system logs ds/istio-cni-node`). Перезапуск пода это крайняя мера.

</details>

### PERMISSIVE и STRICT: как включать шифрование без аварии

Если сразу запретить открытый трафик, все клиенты вне mesh перестанут работать. Поэтому режим задают объектом `PeerAuthentication`: `PERMISSIVE` (по умолчанию) принимает и mTLS, и обычный трафик, а `STRICT` только mTLS.

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: default          # одна политика на весь namespace
  namespace: notes
spec:
  mtls:
    mode: STRICT         # только шифрованный трафик с проверкой личности
```

Включают по порядку:

```mermaid
flowchart LR
    %% look ok: S4
    S1["1. Включить в mesh<br>приложение, вход, мониторинг"] --> S2["2. Проверить соединения<br>протокол HBONE"] --> S3{"Все соединения шифрованные?"}
    S3 -->|да| S4["3. Поставить STRICT"]
    S3 -->|нет| S1
```

Забудешь Prometheus, и он станет получать обрыв: на графиках пустота, `up == 0`.

> **Прикинь сам:** `STRICT` включён, клиент без mesh получает `Connection reset`. Это баг?
{: .predict}

Нет, так и задумано. Чинят это включением клиента в mesh, а не отменой `STRICT`.

Осторожно: `PeerAuthentication` решает, шифрованное ли соединение, а `AuthorizationPolicy` кому из проверенных можно.

> **Главное:** сначала PERMISSIVE, потом проверка HBONE у всех, и только затем STRICT.
{: .key}

### Waypoint изнутри: когда нужен и что стоит

Если хватает шифрования и доступа по личности, отдельный Envoy не нужен. Waypoint это обычный Deployment с Envoy, объявленный как Gateway с классом `istio-waypoint` (Gateway API из [урока 5.4](../05-kubernetes/04-ingress-gateway.md)). Когда сервису назначен waypoint, ztunnel клиента ведёт трафик сначала к нему. Waypoint читает HTTP, применяет таймауты, retry и L7-политики и лишь потом отдаёт запрос серверу. Ценой становятся ещё один переход (hop) по дороге, чуть больше задержки и ещё один компонент, который может отказать.

Например, `/slow?sec=5` без waypoint идёт `клиент -> ztunnel -> ztunnel -> notes` и возвращает 200 через 5 секунд. С waypoint и таймаутом 2 секунды он вернёт 504 сам. Он же может запретить `DELETE /notes/1`. Касается это только тех сервисов или namespace, где стоит метка `use-waypoint`.

> **Главное:** waypoint нужен только там, где важен HTTP, и включается меткой `use-waypoint`.
{: .key}

> **Проверь понимание:** ты создал Gateway `waypoint`, дождался `Programmed`, но `/slow?sec=5` отвечает 200 через 5 секунд. Что упущено?

<details markdown="1">
<summary>Ответ</summary>

Скорее всего, нет метки `istio.io/use-waypoint=waypoint` на namespace или сервисе: трафик идёт мимо. Проверь колонку `WAYPOINT` в `istioctl ztunnel-config service`.

</details>

### Что сломается, если откажет компонент сетки

| Что отказало | Что происходит |
|---|---|
| `istiod` | Уже работающий трафик идёт дальше. Не обновляются правила и сертификаты, новые поды не получают личность |
| `ztunnel` на одном узле | Трафик подов этого узла в mesh прерывается, пока DaemonSet не перезапустит под. Другие узлы не затронуты |
| waypoint | Сервисы, у которых он указан, не отвечают, остальные работают |
| `istio-cni-node` | Новые поды на этом узле могут не подключиться к mesh |

Если перезапустился ztunnel на узле 2, запросы к его подам на несколько секунд получают обрыв. Найди узел через `kubectl get pods -n istio-system -o wide`, потом читай `kubectl logs` этого пода.

> **Прикинь сам:** упал waypoint, назначенный только сервису `notes`. Ответит ли `postgres` в том же namespace?
{: .predict}

Да: его трафик идёт через ztunnel и от waypoint не зависит.

Осторожно: при отказе ztunnel трафик подов в mesh не пойдёт в обход открытым текстом, а остановится. Безопасность здесь выбрана в ущерб доступности.

> **Главное:** отказ `istiod` не рвёт трафик сразу, а отказ `ztunnel` рвёт трафик подов узла.
{: .key}

### Метрики mesh: что видно без правок кода

Метрики между сервисами появляются сами и одинаково для всех языков. ztunnel отдаёт TCP-метрики (соединения, байты) на порту 15020, а HTTP-метрики (запросы, коды, задержка) есть только у waypoint. Собирают их, как всё в [уроке 8.9](09-k8s-monitoring.md), через ServiceMonitor или PodMonitor, и из них получаются золотые сигналы (сколько запросов, сколько ошибок, как долго отвечает, [урок 8.1](01-observability-slo.md)) для каждой пары «клиент, сервер».

Например, `istio_requests_total` у waypoint покажет `source_workload=curl-ok, destination_workload=notes, response_code=503`, то есть кто именно страдает. Метрики самого `notes` дали бы только общее число.

> **Главное:** ztunnel даёт TCP-метрики, а HTTP-метрики с кодами появляются только у waypoint.
{: .key}

### Когда mesh не нужна

Для трёх сервисов и одной команды выгода обычно меньше цены. Хватит TLS на входе (Gateway), NetworkPolicy для доступа и таймаутов в клиентских библиотеках. Mesh окупается, когда сервисов много, команд несколько и нужны единые шифрование и правила доступа по личности. Балансировка тут лишь малая часть.

> **Главное:** для трёх сервисов и одной команды хватает TLS на входе, NetworkPolicy и таймаутов в клиентах.
{: .key}

## Практика

Среда: кластер kind `notes` (контекст `kind-notes`) с приложением из 8.9 (релиз Helm `notes`, версия образа 0.7.0, ns `notes`), Envoy Gateway и Gateway `notes-gw` из 5.4, `notes.lab` в `/etc/hosts`. Рабочий каталог `~/notes`. На узле kind Istio с профилем ambient требует около 1.5 ГБ памяти, вместе со стеком мониторинга из 8.9 нужно минимум 16 ГБ RAM. Если у тебя 8 ГБ, работай в урезанном режиме из блока ниже: он работает, но без стека мониторинга.

### Если у тебя 8 ГБ

Для Istio нужно 16 ГБ RAM вместе со стеком мониторинга. На 8 ГБ освободи память перед уроком: удали стек мониторинга (`helm -n monitoring uninstall <релиз из 8.9>`, имя покажет `helm -n monitoring list`), это единственное, что нужно остановить. Задание 4 про метрики ztunnel выполни по описанию без запуска. Политику из задания 3 оставь как есть: строка про namespace `monitoring` безвредна, если такого namespace нет. После урока стек мониторинга можно поставить заново командой из 8.9.

### Задание 1. Установка Istio ambient

**Цель:** поставить Istio 1.31.1 профилем `ambient` и убедиться, что три компонента работают.

**Предскажи:** сколько подов `ztunnel` будет в кластере kind с одним узлом? Будет ли в ns `notes` после установки хоть один новый под?

<details markdown="1">
<summary>Ответ</summary>

По одному `ztunnel` и `istio-cni-node` на каждый узел, значит по одному на узле kind. В ns `notes` новых подов нет: Istio ambient ничего не добавляет в поды и их не перезапускает.

</details>

**Шаги:**

1. Скачай `istioctl` (командная утилита Istio) и проверь контрольную сумму (без `curl | bash`). Что делает каждая команда:
   - `mktemp -d` создаёт пустую временную папку, `cd` переходит в неё;
   - `V=` и `BASE=` это переменные, чтобы не повторять версию и адрес;
   - `curl -fsSLO` скачивает файл под его же именем (`-f` падает на ошибке сервера, `-sS` тихо, но с ошибками, `-L` идёт по перенаправлениям, `-O` сохраняет с исходным именем);
   - `cut -d' ' -f1` берёт из `.sha256` только значение хэша, а `sha256sum -c -` сверяет с ним файл: если файл повреждён или подменён, будет `FAILED`;
   - `tar xzf` распаковывает архив, `install -m 0755` кладёт программу в `/usr/local/bin` с правом запуска.

   > Команды для Linux. На Mac скачай `istioctl` под свою систему (`osx-arm64`), а вместо `sha256sum -c -` используй `shasum -a 256 -c -`.

```bash
cd "$(mktemp -d)"
V=1.31.1
BASE=https://github.com/istio/istio/releases/download/$V
curl -fsSLO "$BASE/istioctl-$V-linux-amd64.tar.gz"
curl -fsSLO "$BASE/istioctl-$V-linux-amd64.tar.gz.sha256"
echo "$(cut -d' ' -f1 "istioctl-$V-linux-amd64.tar.gz.sha256")  istioctl-$V-linux-amd64.tar.gz" | sha256sum -c -
tar xzf "istioctl-$V-linux-amd64.tar.gz"
sudo install -m 0755 istioctl /usr/local/bin/istioctl
# без sudo: mkdir -p ~/.local/bin && install -m 0755 istioctl ~/.local/bin/istioctl (и ~/.local/bin должен быть в PATH)
istioctl version --remote=false
```

2. Установи Istio. `istioctl install --set profile=ambient` ставит набор компонентов профиля `ambient` (профиль это готовый набор настроек), `--skip-confirmation` не спрашивает подтверждения. Gateway API уже установлен вместе с Envoy Gateway в 5.4, отдельно его ставить не нужно:

```bash
kubectl config use-context kind-notes
istioctl install --set profile=ambient --skip-confirmation
kubectl -n istio-system get pods
```

**Что должно получиться:**

```text
istioctl-1.31.1-linux-amd64.tar.gz: OK
client version: 1.31.1
NAME                      READY   STATUS    RESTARTS   AGE
istio-cni-node-x7k2q      1/1     Running   0          40s
istiod-6c9d7b8f5-4hm2p    1/1     Running   0          55s
ztunnel-9wq5d             1/1     Running   0          40s
```

**Как читать вывод:** `OK` от `sha256sum` значит, что архив цел. В таблице подов `READY 1/1` (один контейнер из одного готов), `STATUS Running`, `RESTARTS 0`. На одном узле kind будет три пода: `istiod`, `ztunnel`, `istio-cni-node`. На трёх узлах из урока 5.1 их семь: `ztunnel` и `istio-cni-node` стоят на каждом. Хвосты в именах подов случайные, у тебя будут другие.

**Объясни себе:**

- Почему ztunnel развёрнут DaemonSet, а istiod Deployment?
- Что произойдёт с работающими подами `notes` сразу после установки?

**Типичные ошибки:**

- `sha256sum: WARNING: 1 computed checksum did NOT match`: архив скачался не полностью. Удали файл и скачай заново.
- `ztunnel ... CrashLoopBackOff` и в логах `too many open files`: у узла (контейнера kind) мало inotify-лимитов. Подними `sudo sysctl fs.inotify.max_user_instances=512` на хосте.

### Задание 2. Включаем namespace в mesh и смотрим mTLS

**Цель:** подключить `notes` к ambient без перезапуска подов и увидеть, что трафик между подами идёт по HBONE с identity.

**Предскажи:** изменится ли число контейнеров в поде `notes` после включения в mesh? Если из ns без mesh отправить запрос на `notes:8080`, он пройдёт?

<details markdown="1">
<summary>Ответ</summary>

Число контейнеров не изменится: прокси не внутри пода, а на узле. Запрос из ns без mesh пройдёт: режим по умолчанию разрешает и mTLS, и обычный трафик (в Istio это PERMISSIVE). Именно поэтому можно включать mesh постепенно.

</details>

**Шаги:**

1. Разбор. `kubectl label namespace <имя> istio.io/dataplane-mode=ambient` навешивает ярлык, по которому Istio включает namespace в mesh (`--overwrite` перезаписывает ярлык, если он уже был). Цикл `for ns in ...; do ...; done` повторяет команду для каждого имени, `kubectl get ns "$ns" >/dev/null 2>&1 &&` пропускает namespace, которого нет (например, `monitoring` без стека 8.9). `kubectl get ns -L <ярлык>` показывает ярлык отдельной колонкой. Создай тестовый namespace клиентов и включи в ambient три namespace: приложение, клиенты и вход. Envoy Gateway включаем в mesh, чтобы его трафик имел identity:

```bash
kubectl create namespace mesh-lab
for ns in notes mesh-lab envoy-gateway-system monitoring; do
  kubectl get ns "$ns" >/dev/null 2>&1 && \
  kubectl label namespace "$ns" istio.io/dataplane-mode=ambient --overwrite
done
kubectl get ns -L istio.io/dataplane-mode
```

2. Если в ns `notes` действует default-deny из 5.12, разреши порт HBONE (учебное правило, не часть проекта). Открыть нужно обе стороны: поды теперь шлют и принимают трафик через 15008, а waypoint из задания 4 берёт настройки у istiod по порту 15012. Адрес `169.254.7.127` это пробы kubelet, так их видит под в ambient:

```bash
kubectl apply -f - <<'YAML'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-hbone
  namespace: notes
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
  ingress:
    - ports:
        - port: 15008
          protocol: TCP
    - from:
        - ipBlock:
            cidr: 169.254.7.127/32
  egress:
    - ports:
        - port: 15008
          protocol: TCP
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: istio-system
      ports:
        - port: 15012
          protocol: TCP
YAML
```

3. Запусти два клиента с разными ServiceAccount и вызови приложение. Разбор: `kubectl run <имя> --image=... --command -- sleep 3600` запускает под, который просто спит час (мы будем заходить в него), `--overrides='{...}'` подставляет ему нужный ServiceAccount, `kubectl wait --for=condition=Ready` ждёт готовности, `kubectl exec <под> -- <команда>` выполняет команду внутри пода, а `curl -s` тихо скачивает страницу:

```bash
kubectl -n mesh-lab create serviceaccount curl-ok
kubectl -n mesh-lab create serviceaccount curl-bad
for sa in curl-ok curl-bad; do
  kubectl -n mesh-lab run "$sa" --image=curlimages/curl:8.16.0 \
    --overrides="{\"spec\":{\"serviceAccountName\":\"$sa\"}}" \
    --command -- sleep 3600
done
kubectl -n mesh-lab wait --for=condition=Ready pod/curl-ok pod/curl-bad --timeout=90s
kubectl -n mesh-lab exec curl-ok -- curl -s http://notes.notes:8080/
```

4. Проверь, что трафик идёт через HBONE, и найди identity в логе ztunnel. `istioctl ztunnel-config workload` показывает, каких рабочих нагрузок ztunnel знает и каким протоколом с ними ходит. `kubectl logs ds/ztunnel` читает лог DaemonSet, `grep` оставляет строки про соединения, `tail -n 2` берёт две последние:

```bash
istioctl ztunnel-config workload --workload-namespace notes
kubectl -n istio-system logs ds/ztunnel --tail=200 | grep 'src.identity' | grep 'curl-ok' | tail -n 2
```

**Что должно получиться:**

```text
Notes service v0.7.0
NAMESPACE POD NAME       ADDRESS     NODE          WAYPOINT PROTOCOL
notes     notes-7d9f8b6c5-x2k4p 10.244.0.15 notes-control-plane None     HBONE
```

**Как читать вывод:** `--workload-namespace notes` оставляет только нагрузки namespace `notes` (флаг `-n` здесь не подходит: он указывает, где искать сам ztunnel). `Notes service v0.7.0` это ответ приложения (версия может выглядеть иначе, сверь по ответу своего приложения). В таблице колонка `PROTOCOL`: `HBONE` значит, что нагрузка в mesh, `TCP` значит, что нет. `WAYPOINT None` пока waypoint не создан. Формат строк и набор колонок зависят от версии `istioctl`, важен смысл: нужная нагрузка есть и идёт по `HBONE`.

В логе ztunnel последняя команда печатает строки вида (формат зависит от версии, ниже сокращённый пример):

```text
info access connection complete src.workload="curl-ok" src.namespace="mesh-lab" src.identity="spiffe://cluster.local/ns/mesh-lab/sa/curl-ok" dst.service="notes.notes.svc.cluster.local" dst.namespace="notes" direction="inbound"
```

Нужны поля `src.identity` (кто пришёл) и `dst.service` (куда). Число подов в `notes` и число контейнеров в них прежнее.

**Объясни себе:**

- Откуда у клиентского пода взялся SPIFFE-идентификатор, если приложение ничего не настраивало?
- Почему ingress из `envoy-gateway-system` мы включили в mesh, хотя Envoy Gateway остался прежним?

**Типичные ошибки:**

- `curl: (7) Failed to connect to notes.notes port 8080 after 5 ms: Could not connect to server`: в ns `notes` действует default-deny без правила для 15008. Примени `allow-hbone` из шага 2.
- `Error from server (Forbidden): pods "curl-ok" is forbidden: violates PodSecurity`: клиент создан в ns `notes` с PSS `restricted`. Клиенты живут в `mesh-lab`, там PSS не включён.
- Пусто в `PROTOCOL` (`TCP` вместо `HBONE`): namespace без метки или `istio-cni-node` не отработал на узле. Проверь `kubectl get ns notes --show-labels` и лог `kubectl -n istio-system logs ds/istio-cni-node`; перезапуск пода только как крайняя мера.

### Задание 3. AuthorizationPolicy: пускаем только своих

**Цель:** ограничить доступ к приложению так, чтобы работали ingress, Prometheus и один клиент, а второй клиент получил отказ.

**Предскажи:** после применения политики `ALLOW` на `notes` что получит `curl-bad`? А что увидит внешний пользователь через `https://notes.lab`, если `envoy-gateway-system` не перечислить в политике?

<details markdown="1">
<summary>Ответ</summary>

`curl-bad` получит отказ на уровне соединения (`curl: (56) Recv failure: Connection reset by peer` или `(52) Empty reply`). Внешний пользователь без строки про `envoy-gateway-system` получит 503 от Envoy Gateway: `upstream connect error or disconnect/reset before headers. reset reason: connection termination`. Политика ALLOW отсекает всё, что не перечислено.

</details>

**Шаги:**

1. Создай `k8s/mesh/authz-policy.yaml`:

```yaml
# Разрешаем доступ к приложению notes только доверенным источникам.
# Всё, что не перечислено, отклоняется ztunnel (L4, по identity).
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: notes-allow
  namespace: notes
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: notes
  action: ALLOW
  rules:
    - from:
        # Вход в кластер: Envoy Gateway
        - source:
            namespaces: ["envoy-gateway-system"]
        # Сбор метрик: Prometheus
        - source:
            namespaces: ["monitoring"]
        # Единственный разрешённый учебный клиент
        - source:
            principals: ["cluster.local/ns/mesh-lab/sa/curl-ok"]
        # Waypoint из задания 4: после его включения ztunnel видит identity waypoint, а не клиента
        - source:
            principals: ["cluster.local/ns/notes/sa/waypoint"]
      to:
        - operation:
            ports: ["8080"]
```

2. Примени и проверь три пути. В `curl`: `-o /dev/null` выбрасывает тело ответа, `-w '%{http_code}\n'` печатает только HTTP-код, `--max-time 5` ограничивает ожидание пятью секундами, `--resolve notes.lab:443:127.0.0.1` подсказывает, что имя `notes.lab` живёт на `127.0.0.1` (обход DNS), `-k` не проверяет самоподписанный сертификат:

```bash
kubectl apply -f k8s/mesh/authz-policy.yaml
kubectl -n mesh-lab exec curl-ok -- curl -s -o /dev/null -w '%{http_code}\n' http://notes.notes:8080/healthz
kubectl -n mesh-lab exec curl-bad -- curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 http://notes.notes:8080/healthz
curl -sk --resolve notes.lab:443:127.0.0.1 -o /dev/null -w '%{http_code}\n' https://notes.lab/healthz
```

**Что должно получиться:**

```text
200
000
200
```

**Как читать вывод:** первая строка это `curl-ok` (в списке, код 200), вторая `curl-bad` (не в списке), третья вход снаружи. `000` у `curl-bad` значит, что HTTP-кода нет вовсе: соединение оборвано до ответа.

**Объясни себе:**

- Почему отказ приходит не как HTTP 403, а как обрыв соединения?
- Что случилось бы с метриками в Prometheus, если бы строки `monitoring` не было?

**Типичные ошибки:**

- `error: unable to recognize "k8s/mesh/authz-policy.yaml": no matches for kind "AuthorizationPolicy" in version "security.istio.io/v1"`: Istio не установлен или CRD не созданы; вернись к заданию 1.
- `upstream connect error or disconnect/reset before headers. reset reason: connection termination` на `https://notes.lab`: вход не в списке. Проверь, что `envoy-gateway-system` в ambient и стоит в политике.
- `curl-ok` тоже получает `000`: опечатка в identity. Он строится как `cluster.local/ns/<namespace>/sa/<serviceaccount>`, без префикса `spiffe://`.

### Задание 4. Waypoint: таймаут, retry и L7

**Цель:** добавить waypoint для сервиса `notes` и настроить таймаут и повтор запросов, которых без него не было.

**Предскажи:** демонстрационный `/slow?sec=5` при таймауте 2 секунды на waypoint. Какой статус вернётся клиенту и сколько времени займёт запрос?

<details markdown="1">
<summary>Ответ</summary>

Около 2 секунд и статус 504 (Gateway Timeout): waypoint сам обрывает ожидание. Без waypoint запрос длился бы все 5 секунд и вернул 200.

</details>

**Шаги:**

1. Создай `k8s/mesh/waypoint.yaml`: сам waypoint и правило для внутренних вызовов сервиса `notes`:

```yaml
# Waypoint: L7-прокси для сервисов namespace notes.
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: waypoint
  namespace: notes
  labels:
    istio.io/waypoint-for: service
spec:
  gatewayClassName: istio-waypoint
  listeners:
    - name: mesh
      port: 15008
      protocol: HBONE
---
# Таймаут и повторы для вызовов Service notes внутри кластера.
# Поле retry в Gateway API экспериментальное: проверь актуальную версию на странице проекта.
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: notes-mesh
  namespace: notes
spec:
  parentRefs:
    - group: ""
      kind: Service
      name: notes
      port: 8080
  rules:
    # retry только для идемпотентных методов: повтор GET и HEAD безопасен
    - matches:
        - method: GET
        - method: HEAD
      timeouts:
        request: 2s
      retry:
        attempts: 2
        backoff: 100ms
        codes: [503]
      backendRefs:
        - name: notes
          port: 8080
    # остальные методы (POST /notes и другие): только таймаут, без повторов
    - timeouts:
        request: 2s
      backendRefs:
        - name: notes
          port: 8080
```

2. Поле `retry` есть только в экспериментальном канале Gateway API. Проверь, есть ли оно в твоих CRD, и если нет, поставь экспериментальные CRD той же версии, что стоит в кластере (версию читаем из аннотации CRD, ссылка формируется из неё):

```bash
kubectl explain httproute.spec.rules.retry 2>&1 | head -n 3
GWV=$(kubectl get crd gateways.gateway.networking.k8s.io -o jsonpath='{.metadata.annotations.gateway\.networking\.k8s\.io/bundle-version}')
echo "$GWV"
kubectl apply --server-side -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/$GWV/experimental-install.yaml"
kubectl explain httproute.spec.rules.retry 2>&1 | head -n 3
```

Envoy Gateway из урока 5.4 уже поставил экспериментальные CRD, поэтому первая команда покажет описание поля `retry`, и остальное пропусти. Если `GWV` пустой, версию CRD ты поставил другим способом: смотри её в `kubectl get crd gateways.gateway.networking.k8s.io -o yaml`. Если CRD стоят из стандартного набора, установку экспериментальных поверх них отклонит политика `safe-upgrades`. В учебном кластере её можно снять: `kubectl delete validatingadmissionpolicybinding safe-upgrades.gateway.networking.k8s.io`.

3. Примени, привяжи waypoint к namespace и проверь таймаут. Разбор: `kubectl wait --for=condition=Programmed` ждёт, пока Istio создаст под waypoint. Ярлык `istio.io/use-waypoint=waypoint` на namespace говорит: «направляй трафик сервисов этого namespace через waypoint». После этого к приложению приходит уже waypoint, и ztunnel проверяет его identity (`cluster.local/ns/notes/sa/waypoint`), поэтому мы добавили её в политику из задания 3; L7-правила по пути и методу вешают на сам waypoint через `targetRefs`. Правило с `retry` в `waypoint.yaml` ограничено методами GET и HEAD: повтор `POST /notes` мог бы создать заметку дважды. `time` перед командой печатает, сколько она длилась:

```bash
kubectl apply -f k8s/mesh/waypoint.yaml
kubectl -n notes wait --for=condition=Programmed gateway/waypoint --timeout=90s
kubectl label namespace notes istio.io/use-waypoint=waypoint --overwrite
istioctl ztunnel-config service --service-namespace notes
time kubectl -n mesh-lab exec curl-ok -- curl -s -o /dev/null -w '%{http_code}\n' 'http://notes.notes:8080/slow?sec=5'
```

4. Добавь L7-политику на сам waypoint: запрет `DELETE /notes/1`. Её привязывают через `targetRefs` (а не `selector`) к Gateway `waypoint`, потому что метод и путь проверяет только waypoint. Создай `k8s/mesh/authz-waypoint.yaml`, примени и проверь два запроса:

```yaml
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: notes-deny-delete
  namespace: notes
spec:
  targetRefs:
    - group: gateway.networking.k8s.io
      kind: Gateway
      name: waypoint
  action: DENY
  rules:
    - to:
        - operation:
            methods: ["DELETE"]
            paths: ["/notes/1"]
```

```bash
kubectl apply -f k8s/mesh/authz-waypoint.yaml
kubectl -n mesh-lab exec curl-ok -- curl -s -w ' %{http_code}\n' -X DELETE http://notes.notes:8080/notes/1
kubectl -n mesh-lab exec curl-ok -- curl -s -o /dev/null -w '%{http_code}\n' http://notes.notes:8080/healthz
```

**Что должно получиться:**

```text
gateway.gateway.networking.k8s.io/waypoint condition met
NAMESPACE SERVICE NAME       SERVICE VIP   WAYPOINT ENDPOINTS
notes     notes              10.96.44.120  waypoint 1/1
504

real    0m2.1s
RBAC: access denied 403
200
```

**Как читать вывод:** `Programmed` значит, что waypoint готов. В колонке `WAYPOINT` у сервиса теперь имя waypoint. `504` это Gateway Timeout, и `real 0m2.1s` подтверждает, что ждали около двух секунд, а не пять: сработал таймаут waypoint. Две последние строки это шаг 4: `DELETE /notes/1` отклонён самим waypoint с текстом `RBAC: access denied` и кодом 403, а обычный `GET` проходит.

**Объясни себе:**

- Почему таймаут потребовал waypoint, а mTLS в задании 2 нет?
- Чем повтор запроса опасен для `POST /notes` и когда retry безопасен (вернёшься к вопросу в [уроке 8.11](11-reliability-patterns-burn-rate.md))?

**Типичные ошибки:**

- `no matches for kind "Gateway" in version "gateway.networking.k8s.io/v1"` при `kubectl apply -f k8s/mesh/waypoint.yaml`: нет CRD Gateway API. Проверь `kubectl get crd gateways.gateway.networking.k8s.io`; они приходят с манифестом Envoy Gateway (урок 5.4).
- `The HTTPRoute "notes-mesh" is invalid: spec.rules[0].retry: Invalid value`: в установленных CRD Gateway API (стандартный канал) нет экспериментального поля `retry`. Либо поставь CRD экспериментального канала той версии Gateway API, которая указана в таблице совместимости твоей версии Istio (версию мы не проверяли), либо убери блок `retry`, таймаут останется рабочим. Повторы можно задать и классическим `VirtualService` с `retries`, но в ambient это работает не во всех сочетаниях, смотри документацию.
- `WAYPOINT` пустой в списке сервисов: не выставлена метка `istio.io/use-waypoint` на namespace или сервис.
- Запрос на `/slow?sec=5` возвращает 200 за 5 секунд: трафик идёт мимо waypoint. Проверь, что клиент в ambient namespace и вызывает имя сервиса, а не IP пода.

### Задание 5. Шаг проекта: mesh в «Заметках» и уборка

**Цель:** зафиксировать mesh-манифесты в проекте, убедиться, что сервис по-прежнему доступен снаружи, и снять Istio, потому что в базовую платформу он не входит.

**Предскажи:** после `istioctl uninstall` метки `istio.io/dataplane-mode` на namespace останутся. Что произойдёт с трафиком?

<details markdown="1">
<summary>Ответ</summary>

Трафик пойдёт как обычно: метка сама по себе ничего не делает без ztunnel. Но AuthorizationPolicy и Gateway `waypoint` остаются как объекты; их нужно удалить явно, иначе кластер захламлён. Метки тоже убирай.

</details>

**Шаги:**

1. Убедись, что в репозитории лежат все три файла, и закоммить:

```bash
cd ~/notes
ls k8s/mesh/
git add k8s/mesh/authz-policy.yaml k8s/mesh/waypoint.yaml k8s/mesh/authz-waypoint.yaml
git commit -m "Istio ambient: AuthorizationPolicy и waypoint (учебный шаг 8.10)"
```

2. Проверь полный путь снаружи и метрики через Prometheus (пропусти второе в режиме 8 ГБ; Compose-мониторинг должен оставаться остановленным, как в 8.9, иначе он перехватит порт 9090). Разбор: `port-forward ... &` запускает проброс порта в фоне, `sleep 3` ждёт, пока он поднимется, `curl` обращается к HTTP API Prometheus (`up{job="notes"}` в URL-кодировке), `head -c 200` берёт первые 200 символов, `PF=$!` запоминает номер фонового процесса, `kill $PF` останавливает именно его:

```bash
curl -sk --resolve notes.lab:443:127.0.0.1 https://notes.lab/
kubectl -n monitoring port-forward svc/kps-prometheus 9090:9090 >/dev/null 2>&1 &
PF=$!
sleep 3; curl -s 'http://localhost:9090/api/v1/query?query=up%7Bjob%3D%22notes%22%7D' | head -c 200; kill $PF
```

3. Сними mesh в правильном порядке: политики и метки, потом Istio:

```bash
kubectl delete -f k8s/mesh/authz-waypoint.yaml -f k8s/mesh/authz-policy.yaml -f k8s/mesh/waypoint.yaml
for ns in notes mesh-lab envoy-gateway-system monitoring; do
  kubectl label namespace "$ns" istio.io/dataplane-mode- istio.io/use-waypoint- 2>/dev/null
done
kubectl delete networkpolicy allow-hbone -n notes --ignore-not-found
kubectl delete namespace mesh-lab
istioctl uninstall --purge -y
kubectl delete namespace istio-system
kubectl -n notes get pods
```

**Что должно получиться:**

```text
Notes service v0.7.0
{"status":"success","data":{"resultType":"vector","result":[{"metric":{"__name__":"up",
namespace "istio-system" deleted
NAME                     READY   STATUS    RESTARTS   AGE
notes-7d9f8b6c5-x2k4p    1/1     Running   0          2h
```

**Как читать вывод:** в JSON `"status":"success"` и непустой `result` с `"__name__":"up"` значат, что Prometheus по-прежнему видит приложение (`head -c 200` обрезает строку). После удаления mesh в `notes` те же поды, без перезапусков (`AGE` не сбросился).

Проект: `k8s/mesh/authz-policy.yaml`, `k8s/mesh/waypoint.yaml` и `k8s/mesh/authz-waypoint.yaml`, приложение v7, образ 0.7.0.

**Объясни себе:**

- Почему порядок «сначала политики и метки, потом uninstall» важен?
- Что из mesh тебе реально нужно в проде «Заметок», а что избыточно?

**Типичные ошибки:**

- `Error from server (NotFound): error when deleting "k8s/mesh/waypoint.yaml": gateways.gateway.networking.k8s.io "waypoint" not found`: уже удалён вручную. Безвредно, ключ `--ignore-not-found` заглушит.
- `namespace "istio-system" is being terminated` долго: ждёт удаления ресурсов. Посмотри `kubectl get all -n istio-system`, обычно проходит за минуту.
- Приложение отвечает 503 после uninstall: остался `AuthorizationPolicy` (из `authz-policy.yaml` или `authz-waypoint.yaml`) или waypoint. `kubectl get authorizationpolicy,gateway -A`.

## Сломай и почини

Запусти один из сценариев (номер 1, 2 или 3; `fix` возвращает рабочее состояние). Скрипт лежит в репозитории курса, поэтому не качай его из сети по одной ссылке, а возьми из локального клона: `git clone` ниже скачивает репозиторий целиком в `~/learning-course`. Читать скрипт до диагностики не нужно: в нём ответ. После упражнения прочитай его, чтобы увидеть, что именно он менял. Цель: найти причину по симптомам. Нужен кластер с заданиями 2-4 (Istio ещё не удалён).

```bash
git clone --depth 1 https://github.com/distinguished-sre/learning.git ~/learning-course 2>/dev/null || git -C ~/learning-course pull -q
bash ~/learning-course/devops/project/notes/break/8.10/break.sh 1
```

### Симптом

Тебе сообщили одно из трёх: (1) снаружи `https://notes.lab` отвечает `503 upstream connect error or disconnect/reset before headers`, хотя поды `Running`; (2) трафик между сервисами не шифруется, ztunnel показывает `TCP` вместо `HBONE`; (3) таймаут 2 секунды в `HTTPRoute` есть, но `/slow?sec=5` всё равно отвечает 200 через 5 секунд.

### Гипотезы

1. Политика `AuthorizationPolicy` отсекает вход (Envoy Gateway не в списке разрешённых).
2. Namespace не включён в ambient (нет метки), либо под создан раньше и не подхвачен.
3. Waypoint создан, но не привязан к сервису или namespace (нет метки `istio.io/use-waypoint`, waypoint не `Programmed`).

### Проверки

```bash
kubectl get authorizationpolicy -A
kubectl get ns notes envoy-gateway-system --show-labels
istioctl ztunnel-config workload --workload-namespace notes
istioctl ztunnel-config service --service-namespace notes
kubectl -n notes get gateway waypoint
kubectl -n istio-system logs ds/ztunnel --tail=50 | grep -iE 'rejection|denied'
```

Смотри на: есть ли ALLOW-политика и кого она перечисляет; колонку `PROTOCOL` (HBONE или TCP); колонку `WAYPOINT` у сервиса; в логе ztunnel слова `policy rejection`.

### Исправление

<details markdown="1">
<summary>Разбор трёх сценариев</summary>

1. Политика без `envoy-gateway-system` (или с неверным identity): поправь `from.source` в `k8s/mesh/authz-policy.yaml`, `kubectl apply`. Идентификатор строится как `cluster.local/ns/<ns>/sa/<sa>`, а вход проверяй по namespace. Проверка: `curl -sk --resolve notes.lab:443:127.0.0.1 https://notes.lab/healthz` отдаёт 200.
2. Нет метки: `kubectl label namespace notes istio.io/dataplane-mode=ambient`. Поды перезапускать не нужно, но новые соединения пойдут по HBONE, а долгоживущие старые останутся как были.
3. Waypoint не привязан: `kubectl label namespace notes istio.io/use-waypoint=waypoint`, дождись `Programmed` у Gateway. Проверка: колонка `WAYPOINT` в `ztunnel-config service` не пуста, а `/slow?sec=5` даёт 504 за 2 секунды.

Общая мысль: в ambient у каждой из трёх поломок свой слой. Идентичность и метки смотри в ztunnel, L7-правила смотри в waypoint, вход смотри в Gateway.

</details>

## ИИ в помощь

Общие правила работы с ИИ-помощником собраны на странице [«ИИ-помощник»](../../load-tester/ai.md), здесь только сценарии этой темы.

**Задача:** найти, почему клиент потерял доступ после политики.

```text
В namespace notes создана одна AuthorizationPolicy с action ALLOW для сервиса notes, где from.source разрешает только namespace envoy-gateway-system. Prometheus из namespace monitoring перестал собирать метрики. Объясни причину и как проверить.
```
{: .wrap}

**Проверь ответ:** после первой ALLOW-политики разрешено только перечисленное, поэтому `monitoring` надо добавить в список. Типичная ошибка: искать причину в Prometheus или в сертификатах.

**Задача:** оценить риск retry.

```text
Приложение делает до 3 попыток (первая и 2 повтора), waypoint на каждую ещё до 3, запрос POST /orders. Сколько запросов получит упавший сервис от одного вызова и что с POST?
```
{: .wrap}

**Проверь ответ:** 3 × 3 = 9 запросов, и повторять `POST` без идемпотентности нельзя. Проверь арифметику сам.

**Задача:** спланировать переход на STRICT.

```text
В namespace notes есть приложение, вход через Envoy Gateway и Prometheus из другого namespace. Составь план безопасного перехода с PERMISSIVE на STRICT с проверками перед каждым шагом.
```
{: .wrap}

**Проверь ответ:** сначала все участники в mesh, затем проверка протокола HBONE у соединений, `STRICT` последним. Типичная ошибка: пропустить Prometheus.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| service mesh (сервисная сетка) | Слой инфраструктуры, который шифрует и контролирует трафик между сервисами, не меняя их код |
| control plane | Управляющая часть: хранит правила, выдаёт сертификаты (в Istio это `istiod`) |
| data plane | Часть данных: прокси, через которые идёт трафик |
| mTLS | TLS, где обе стороны предъявляют сертификаты |
| identity (личность) | Имя нагрузки, подтверждённое сертификатом (ServiceAccount и namespace) |
| SPIFFE | Договорённый формат имён-личностей вида `spiffe://cluster.local/ns/notes/sa/notes` |
| sidecar | Прокси в отдельном контейнере в каждом поде |
| ambient | Режим Istio без прицепов: ztunnel на узле и необязательный waypoint |
| ztunnel | Прокси на каждом узле: шифрует и применяет L4-правила |
| waypoint | Необязательный Envoy для L7: пути, методы, таймауты, retry |
| HBONE | Шифрованный туннель между ztunnel по порту 15008 |
| L4 / L7 | Уровень адресов и портов / уровень содержимого HTTP |
| AuthorizationPolicy | Объект с правилами «кому можно к кому» |
| прокси (proxy) | Программа-посредник: принимает соединение от клиента и сама открывает второе к серверу |
| Envoy | Популярный прокси для сетей с большим числом сервисов; основа waypoint и Envoy Gateway |
| PeerAuthentication | Объект, который задаёт режим mTLS (PERMISSIVE или STRICT) |
| токен ServiceAccount | Файл в поде, подтверждающий, от чьего имени он работает; по нему `istiod` выдаёт сертификат |
| PERMISSIVE / STRICT | Режим принимает и шифрованный, и обычный трафик / только шифрованный |
| retry / timeout | Повтор неудачного запроса / ограничение времени ожидания |
| retry storm | Лавина повторов, которая добивает упавший сервис |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Вопросы с пометкой «часто» задают почти на каждом собеседовании по теме урока: начни с них.

{% include interview.html %}

## Проверено на версиях

- Не прогонялось: кластер и Istio не запускались, выводы `istioctl`, `kubectl` и лога ztunnel показаны по документации и могут отличаться форматом колонок; манифесты проверены чтением
- Istio: 1.31.1 (профиль `ambient`)
- Envoy Gateway: v1.9.2
- Kubernetes: версия из kind, закреплённого в уроке 5.1
- Gateway API: CRD из релиза Envoy Gateway v1.9.2 (поле `retry` в HTTPRoute экспериментальное: проверь актуальную версию на странице проекта)
- curl (образ клиента): curlimages/curl 8.16.0
- kube-prometheus-stack: chart 91.8.2
- `break.sh`: `shellcheck` без замечаний, не запускался

## Итог урока: ты умеешь

- [ ] умею объяснить, что даёт service mesh и чем ambient отличается от sidecar
- [ ] умею установить Istio ambient и проверить его компоненты
- [ ] умею подключить namespace к mesh меткой и увидеть HBONE и identity
- [ ] умею написать AuthorizationPolicy по namespace и ServiceAccount и предсказать, кого она закроет
- [ ] умею создать waypoint и настроить таймаут для сервиса
- [ ] умею диагностировать 503 после включения политики по политикам, меткам и логу ztunnel
- [ ] умею снять Istio без остатка, не сломав вход и мониторинг

**Дальше:** [Урок 8.11: Надёжность: retry, circuit breaker и burn-rate алерты](11-reliability-patterns-burn-rate.md)
