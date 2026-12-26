---
layout: lesson
title: "Вход в кластер: Ingress и Gateway API"
topic: 5
lesson: "5.4"
time: "3.5 ч"
---

## Зачем это нужно

Service из [урока 5.3](03-services-dns.md) живёт только внутри кластера. А пользователь приходит с браузером, по имени вроде `notes.lab`, на порты 80 и 443, и ему нужен HTTPS (защищённое соединение с замочком: данные между браузером и сайтом зашифрованы). Если пути снаружи до сервиса нет, он увидит вот что:

```text
Адрес в браузере:  http://notes.lab
Ответ:             Не удаётся получить доступ к сайту
```

Приложение при этом работает. Кто-то должен принять соединение, расшифровать его, выбрать сервис по имени сайта и пути и передать запрос дальше. В Kubernetes такой вход описывают объектами. Старый способ называется Ingress, новый стандарт Gateway API, и ты построишь вход на втором.

Шаг проекта: «Заметки» открываются снаружи кластера по `http(s)://notes.lab` через Gateway `notes-gw` и маршрут HTTPRoute `notes`. **Gateway** (шлюз) описывает «двери» входа: на каких портах и для каких имён кластер принимает трафик. **HTTPRoute** (HTTP-маршрут) содержит правила «запросы на такое имя и такой путь отправь в такой сервис».

## Что нужно знать

- [Урок 5.1: свой кластер kind](01-why-k8s-cluster.md): кластер `notes`, в котором порты 80 и 443 твоего компьютера проброшены на порты узла 30080 и 30443.
- [Урок 5.2: Deployment](02-pods-deployments.md): три пода `notes`, метки, команды `get` и `describe`.
- [Урок 5.3: Service и DNS кластера](03-services-dns.md): Service `notes` на порту 8080, список endpoints (адресов подов за сервисом), `kubectl port-forward`.
- [Урок 2.5: nginx как reverse proxy](../02-network/05-nginx.md): обратный прокси (reverse proxy) это программа-посредник, которая принимает запросы от пользователей и передаёт их нужным серверам за ней; здесь то же самое, но на уровне кластера.
- [Урок 2.6: TLS и HTTPS](../02-network/06-tls.md): сертификат (электронный «паспорт» сайта), ключ, SAN (список имён сайта, вписанный в сертификат; подробно ниже), самоподписанный сертификат (выданный самим себе, браузер ему не доверяет).
- [Урок 2.4: HTTP](../02-network/04-http.md): заголовок `Host`, коды 404, 502, 503.

## Картина целиком

Представь бизнес-центр. В нём десятки фирм, у каждой свой кабинет, но входная дверь одна. Посетитель говорит: «Мне в компанию Notes». Охранник смотрит в журнал, находит, куда идти, и провожает. Фирмы не выставляют своих охранников на улицу.

- Здание это кластер, кабинеты это сервисы.
- Охранник это программа-посредник (прокси), которая принимает все запросы снаружи. В нашем курсе это **Envoy**.
- Журнал «кому куда» это правила маршрутизации (решить, куда отправить запрос): **HTTPRoute**.
- Двери (какие порты открыты, какие имена принимаются, какой сертификат) описывает **Gateway**.

Кто нанял охранников и какой они фирмы, скажет объект GatewayClass, о нём в теории.

```mermaid
flowchart TD
    %% look user: B | net: H N E S | app: P
    B["Браузер: http://notes.lab/notes<br>имя берёт из --resolve или /etc/hosts"] -->|"1. notes.lab = 127.0.0.1"| H["Порт 80 компьютера"]
    H -->|"kind пробрасывает"| N["Порт 30080 узла кластера"]
    N --> E["Envoy: прокси внутри кластера<br>читает Host: notes.lab и путь /notes"]
    E -->|"2. по правилам HTTPRoute"| S["Service notes :8080<br>из урока 5.3"]
    S --> P["один из трёх подов notes"]
```

## Теория

### Как трафик попадает в кластер

Поды и ClusterIP это адреса внутренней сети кластера. Впустить трафик снаружи можно тремя способами.

1. **NodePort.** Сервис открывает один и тот же порт (из диапазона 30000-32767) на каждом узле (node, машине кластера; в kind это контейнер Docker). Порты неудобные, а разбора по имени сайта нет: один порт это один сервис.
2. **LoadBalancer.** Кластер просит у облака внешний балансировщик с публичным адресом. Каждый стоит денег и обслуживает один сервис, а в kind его нет.
3. **Общий вход** (reverse proxy, обратный прокси). Одна программа слушает порты 80 и 443, читает из HTTP-запроса заголовок `Host` (имя сайта, которое ввёл клиент, [урок 2.4](../02-network/04-http.md)) и путь и раздаёт запросы по разным сервисам. Это тот же nginx из [урока 2.5](../02-network/05-nginx.md), только настраивается объектами Kubernetes.

Мы строим общий вход: снаружи один адрес и одна пара портов, а внутри сколько угодно сервисов на дешёвом ClusterIP.

**Объект сам ничего не делает.** Ты лишь записываешь в кластер желаемое: «хочу вход для `notes.lab`». Настоящий прокси настраивает **контроллер** (controller), программа внутри кластера, которая следит за такими объектами. Нет контроллера: объект создан, `kubectl` не ругается, а трафика нет. У Deployment и Service контроллеры встроены в Kubernetes, а для входа контроллер ставишь ты сам.

> **Прикинь сам:** у компании три сайта, и все нужно открыть наружу. Сколько внешних адресов и счетов понадобится с LoadBalancer на каждый сайт и сколько с общим входом?
{: .predict}

Три адреса и три счёта против одного адреса. Общий вход различает сайты по заголовку `Host`, а сервисы за ним остаются на дешёвом ClusterIP.

> **Проверь понимание:** ты создал Ingress, `kubectl get ingress` показывает его, а `curl` не отвечает. Что первым делом проверишь?

<details markdown="1">
<summary>Ответ</summary>

Есть ли в кластере Ingress-контроллер и подходит ли `ingressClassName` (имя класса, по которому объект выбирает контроллер). Объект Ingress сам по себе трафик не пропускает, его должен подхватить контроллер. Признак: пустая колонка ADDRESS.

</details>

> **Главное:** снаружи достаточно одного общего входа; объект с описанием сам трафик не пропускает, его должен подхватить контроллер.
{: .key}

### Как прокси выбирает сервис: заголовок Host и путь

На порт 80 приходят запросы для всех сайтов. Отличить нужный Envoy может по двум признакам из самого HTTP-запроса:

```text
GET /notes HTTP/1.1        <- метод, путь (path) и версия протокола
Host: notes.lab            <- для какого сайта запрос
User-Agent: curl/8.5.0     <- кто спрашивает
Accept: */*                <- какие ответы принимает
```

Адрес нужен, чтобы дойти до машины, а `Host` говорит ей, какой из сайтов на ней имеется в виду. Правило `hostnames: [notes.lab]` совпадает, только если в `Host` именно это имя. Отсюда две вещи, на которых ты будешь ловиться:

- Обратишься по IP (`curl http://127.0.0.1/healthz`), и в `Host` окажется `127.0.0.1`: правило не совпадёт, придёт `404`.
- Ключ `--resolve notes.lab:80:127.0.0.1` читается как `имя:порт:адрес`: «пойдёшь на `notes.lab` порт 80, не спрашивай DNS, а иди на 127.0.0.1». В `Host` при этом остаётся `notes.lab`. Почти то же даёт строка в `/etc/hosts`, только без правки системных файлов.

Путь в правиле задают типом. `PathPrefix` со значением `/` совпадает со всеми путями. Значение `/api` поймает `/api` и `/api/notes`, но не `/apiary`: префикс сравнивается по целым кускам между косыми чертами. `Exact` значит точное совпадение. Из нескольких правил побеждает самое точное, поэтому общее `/` можно смело держать на всякий случай.

Осторожно: `hostnames` в HTTPRoute и `hostname` в listener (одной «двери» шлюза) это разные поля. Listener говорит, какие имена шлюз принимает, а маршрут говорит, какие из них его. Если эти два множества не пересекаются, маршрут отклонят с причиной `NoMatchingListenerHostname`.

> **Прикинь сам:** ты вызвал `curl http://127.0.0.1/notes` без `--resolve`. Что ответит Envoy и почему?
{: .predict}

`404`: в заголовке `Host` окажется `127.0.0.1`, правило для `notes.lab` не совпадёт. Прокси жив, он просто не знает, какому сайту адресован запрос.

Вот как выглядят ответы работающего входа (`curl -si` печатает ответ вместе с заголовками, `head -5` оставляет первые пять строк):

```text
$ curl -si https://notes.lab/notes | head -5
HTTP/2 200
content-type: application/json
server: envoy
x-envoy-upstream-service-time: 8

$ curl -si https://notes.lab/missing | head -3
HTTP/2 404
server: envoy
content-length: 0
```

Оба ответа пришли от `envoy`, он принял соединение снаружи. `/notes` нашёл правило и дошёл до приложения (за 8 мс), а для `/missing` правила нет, и вход ответил 404 сам.

> **Главное:** прокси выбирает маршрут по `Host` и пути; `--resolve` подменяет DNS, но оставляет в `Host` нужное имя.
{: .key}

### Ingress: что это и почему он застыл

**Ingress** (`networking.k8s.io/v1`) это первый стандартный объект для входа: правила «хост и путь ведут в Service». Вот минимальный пример:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: notes-demo
  namespace: notes
spec:
  ingressClassName: demo-class     # какой контроллер должен обработать объект; имя выдумано для примера
  rules:
    - host: notes.lab              # для какого имени сайта правило
      http:
        paths:
          - path: /                # для каких путей
            pathType: Prefix       # Prefix = все пути, начинающиеся с /
            backend:
              service:
                name: notes        # отправить в Service notes
                port:
                  number: 8080
```

Умеет он мало: маршруты по хосту и пути и TLS для хоста. Переписывание пути, таймауты и редиректы контроллеры добавили через **аннотации** (annotations): это поля-заметки в `metadata`, которые Kubernetes не разбирает, а читает конкретный контроллер. У каждого свои, поэтому манифест под ingress-nginx в Traefik не заработает. Ещё один объект описывает сразу и точку входа, и маршруты: чтобы команда приложения поправила маршрут, ей дают права там же, где живут сертификаты.

Ingress не удалён и будет жить годами, но новые возможности в него не добавляют. А самый популярный контроллер, **ingress-nginx** (настраивает nginx по объектам Ingress), архивирован в марте 2026, и уязвимости в нём не закрываются ([анонс](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)). Живые кластеры мигрируют на Gateway API. Читать Ingress ты всё равно обязан уметь: в старых кластерах он везде. Для переезда есть утилита: `ingress2gateway print --input-file ingress.yaml --providers ingress-nginx` печатает готовые Gateway и HTTPRoute, а аннотации без аналога перечисляет в предупреждениях.

> **Прикинь сам:** манифест Ingress с аннотациями под ingress-nginx ты применил в кластер, где стоит Traefik. Заработают ли аннотации?
{: .predict}

Нет: аннотации читает только конкретный контроллер, у каждого свои. Объект создастся, но нужные настройки Traefik не увидит.

> **Главное:** Ingress умеет только хост, путь и TLS, всё остальное живёт в аннотациях контроллера; новые кластеры строят на Gateway API.
{: .key}

### Gateway API: три роли и три объекта

**Gateway API** сделан заново с учётом этих ошибок. Вход делится на слои по ролям (role-oriented). В бизнес-центре GatewayClass выбирает, чья охрана в здании, Gateway это двери, а HTTPRoute это записи, к кому как пройти. Арендатор не может сам открыть себе дверь.

| Объект | Кто владеет | Что описывает |
|---|---|---|
| GatewayClass | провайдер платформы | какой контроллер обслуживает шлюзы (аналог StorageClass, класса хранилища из [урока 5.5](05-storage-statefulset-postgres.md)) |
| Gateway | администратор кластера | точка входа: порты, протоколы, имена хостов, сертификаты |
| HTTPRoute | команда приложения | маршруты: хост, путь, заголовки, веса, Service назначения |

Как они связаны:

```mermaid
flowchart TD
    %% look file: R G C | net: S | app: P
    R["HTTPRoute notes<br>какие маршруты: notes.lab, путь / в Service notes:8080"] -->|"parentRefs: notes-gw"| G["Gateway notes-gw<br>двери: порт 80 (HTTP) и 443 (HTTPS), имя notes.lab"]
    G -->|"gatewayClassName: eg"| C["GatewayClass eg<br>кто обслуживает: контроллер Envoy Gateway"]
    R --> S["Service notes"] --> P["поды"]
```

**Listener** (слушатель) это одна «дверь» шлюза: порт, протокол и имя хоста. В нашем Gateway их два: `http` на порту 80 и `https` на порту 443.

Маршрут полем **`parentRefs`** говорит: «я привязываюсь к этому Gateway». А listener полем **`allowedRoutes`** решает, чьи маршруты пустить. Поэтому разработчик не может тихо перехватить чужой домен.

То, ради чего писали аннотации, теперь часть стандарта: веса трафика, сопоставление по заголовкам, переписывание пути, редиректы. Есть и не-HTTP маршруты: GRPCRoute, TLSRoute, TCPRoute.

**Статус вместо ошибок.** Результат контроллер пишет в `status.conditions` каждого объекта. Condition (условие) это запись «тип, True/False, причина, сообщение». Главные такие:

- у Gateway: `Accepted` (контроллер принял объект) и `Programmed` (прокси реально настроен);
- у HTTPRoute: `Accepted` (Gateway принял маршрут) и `ResolvedRefs` (ссылки, в первую очередь на Service, найдены).

Например, в `parentRefs` опечатка: `notes-gateway` вместо `notes-gw`. `kubectl apply` отвечает «created», ведь объект формально корректен. В Envoy Gateway у такого маршрута пустой `status`: привязаться не к чему, писать условие некуда. Снаружи придёт `404`.

> **Прикинь сам:** кто в Gateway API решает, какие маршруты пустить на шлюз, и в каком поле?
{: .predict}

Администратор через Gateway: поле `allowedRoutes` у listener. Команда приложения лишь привязывает HTTPRoute через `parentRefs`.

> **Главное:** GatewayClass выбирает контроллер, Gateway описывает двери, HTTPRoute описывает маршруты; результат контроллер пишет в `status.conditions`.
{: .key}

### Канареечный релиз одним полем: веса в HTTPRoute

Канареечный релиз (canary) это выкатка новой версии сначала на малую долю запросов. В Gateway API для этого есть стандартное поле `weight` у `backendRefs`, а поды новой версии выносят в отдельный Service. Пример свёрнут, в проекте он не нужен.

<details markdown="1">
<summary>Для любопытных: веса и канарейка</summary>

В правиле HTTPRoute можно указать несколько Service в `backendRefs` и дать каждому `weight` (вес). Envoy делит запросы пропорционально весам: доля = вес / сумма всех весов. Service выбирает поды по меткам ([урок 5.3](03-services-dns.md)), поэтому у старой и новой версии должны быть разные метки (например, `version: v1` и `version: v2`) и два отдельных Service.

Фрагмент для чтения, не применяй его (сервиса `notes-canary` в проекте нет):

```yaml
rules:
  - backendRefs:
      - name: notes           # сервис со стабильной версией
        port: 8080
        weight: 90            # 90 из 100 частей
      - name: notes-canary    # сервис с новой версией
        port: 8080
        weight: 10            # 10 из 100 частей
```

Сумма весов 90 + 10 = 100, канарейка получает 10%. Веса 9 и 1 дали бы ту же долю, важно только отношение. Доля считается от суммы весов: при весах 3 и 1 на второй сервис уйдёт 1 / (3 + 1) = 25%. Вес 0 выключает бэкенд: так канарейку откатывают, не удаляя Service.

Выбор случайный, поэтому на малом числе запросов разброс большой (из 10 запросов на канарейку могут попасть и 0, и 3). Вес относится к запросам, а не к пользователям: один человек может получить то старую, то новую версию при двух нажатиях на «обновить».

</details>

> **Главное:** доля запросов равна весу, делённому на сумму весов; вес 0 выключает бэкенд, не удаляя его.
{: .key}

### Кто что разрешает: namespace в Gateway API

В кластере живут несколько команд, каждая в своём namespace ([урок 5.1](01-why-k8s-cluster.md)). Вход общий, и одна команда не должна перехватить домен другой или забрать чужой сертификат. Разрешение поэтому нужно с двух сторон:

1. Маршрут просится на шлюз через `parentRefs`, а шлюз в `allowedRoutes` решает, пустить ли: `from: Same` (только из своего namespace), `All` (из любых) или `Selector` (из namespace с нужной меткой, например `team=shop`).
2. Если объект ссылается на объект из **чужого** namespace (Gateway на Secret с сертификатом), владелец этого объекта создаёт у себя **ReferenceGrant**: «объектам такого-то вида из такого-то namespace можно ссылаться на мой Secret».

Пусть Gateway `notes-gw` живёт в `notes`, а Secret с сертификатом в `certs`. Без ReferenceGrant у listener будет `ResolvedRefs: False` и HTTPS не заработает. Ничего не ломается «громко»: `apply` ответил «created», а порт 443 молчит, поэтому смотри статус.

> **Прикинь сам:** у шлюза `allowedRoutes.namespaces.from: Same`, а команда из другого namespace создала HTTPRoute с верным `parentRefs`. Что увидит команда?
{: .predict}

Маршрут создастся, но шлюз его не примет: `Accepted: False` с причиной `NotAllowedByListeners`, а снаружи будет `404`. Чинить надо на стороне шлюза: расширить `allowedRoutes` осознанно или перенести маршрут в namespace шлюза.

Осторожно: `allowedRoutes: All` это «пускай любого», оставляй его только осознанно.

> **Главное:** разрешение нужно с обеих сторон: маршрут просится через `parentRefs`, шлюз пускает через `allowedRoutes`; чужой Secret требует ReferenceGrant.
{: .key}

### Envoy Gateway и kind

Gateway API только описывает вход, а работу делает реализация. В курсе это Envoy Gateway: **Envoy** это быстрый прокси, а Envoy Gateway это контроллер, который настраивает его по объектам Gateway API. Gateway, HTTPRoute и другие это **CRD** (Custom Resource Definition), то есть новые виды объектов, которым Kubernetes обучают установкой. Всё ставится одним `kubectl apply` из манифеста релиза, без Helm ([урок 5.9](09-helm.md)). Другие реализации (Traefik, Cilium, Istio) читают те же объекты.

Что происходит после установки, по шагам:

1. Контроллер `envoy-gateway` запускается в отдельном namespace `envoy-gateway-system` и следит за объектами Gateway API.
2. Ты создаёшь Gateway. Контроллер видит его и **сам** создаёт Deployment и Service с Envoy. Этих объектов нет в твоих файлах, ты их не пишешь.
3. Envoy получает от контроллера настройки из твоих Gateway и HTTPRoute и начинает слушать порты.
4. В облаке этот Service получил бы тип LoadBalancer и внешний адрес. В kind балансировщика нет, поэтому объектом **EnvoyProxy** (настройки Envoy, CRD из Envoy Gateway) мы просим тип NodePort с фиксированными портами 30080 и 30443.

Почему фиксированные. В [уроке 5.1](01-why-k8s-cluster.md) ты указал `extraPortMappings`: порт 80 компьютера Docker пробрасывает на порт 30080 узла, порт 443 на 30443. Случайный NodePort вроде 31844 с пробросом не совпал бы. Получается цепочка:

```mermaid
flowchart LR
    %% look main: D
    A["notes.lab:80"] --> B["127.0.0.1:80<br>компьютер"] --> C["узел kind :30080<br>NodePort"] --> D["Envoy<br>прокси"] --> E["Service notes<br>урок 5.3"] --> F["под"]
```

Номера стоят в двух местах: в `kind.yaml` (урок 5.1) и в `EnvoyProxy` (этот урок). Разойдутся, и браузер получит отказ соединения или пустой ответ (`curl: (7)` или `(52)`).

> **Прикинь сам:** почему для kind порты Service Envoy нужно закрепить, а в облаке не нужно?
{: .predict}

kind пробросил на компьютер только порты узла 30080 и 30443, а случайный NodePort с ними не совпал бы. В облаке балансировщик получает свой адрес и порты 80 и 443.

> **Проверь понимание:** `curl http://notes.lab/` с компьютера даёт `Connection refused`, хотя Envoy в кластере запущен. Что сверишь?

<details markdown="1">
<summary>Ответ</summary>

Номера портов в двух местах: `extraPortMappings` в `kind.yaml` (30080 и 30443) и `nodePort` в `EnvoyProxy`. Фактический NodePort виден в `kubectl -n envoy-gateway-system get svc`. Если там случайный порт вроде 31844, проброс kind идёт в пустоту.

</details>

> **Главное:** контроллер сам создаёт Deployment и Service с Envoy; в kind цепочка держится на совпадении номеров портов в конфиге kind и в EnvoyProxy.
{: .key}

### Откуда Envoy берёт адреса подов

Выбрав правило, Envoy шлёт запрос на один из подов. Адреса он берёт из EndpointSlice ([урок 5.3](03-services-dns.md)) сам и не ходит через ClusterIP и kube-proxy. Service здесь нужен как источник списка подов и как имя для маршрута. Поэтому, когда готовых подов нет, Envoy отвечает `503`: слать некуда. Настройки после `apply` доходят до Envoy на лету, обычно за секунды.

> **Прикинь сам:** у сервиса `notes` нет готовых подов. Что получит клиент через Envoy?
{: .predict}

`503`: маршрут есть, но слать некуда.

> **Главное:** Envoy берёт адреса готовых подов из EndpointSlice и шлёт запрос напрямую; нет готовых подов, значит `503`.
{: .key}

### TLS на Gateway

**TLS** превращает HTTP в HTTPS ([урок 2.6](../02-network/06-tls.md)). Ему нужны сертификат («паспорт» сайта) и приватный ключ, который никому не показывают и не кладут в git.

В Gateway API они лежат в **Secret** типа `kubernetes.io/tls` (объект для секретных данных, [урок 5.6](06-config-secrets.md)) в полях `tls.crt` и `tls.key`. Listener HTTPS ссылается на него через `certificateRefs`. Режим `Terminate` значит, что шифрование заканчивается на Envoy, а до пода внутри кластера запрос идёт обычным HTTP. Поды про сертификаты не знают, и менять сертификат нужно в одном месте.

```mermaid
flowchart LR
    %% look user: B | net: E | app: P
    B["браузер"] -->|"HTTPS, зашифровано"| E["Envoy<br>здесь TLS заканчивается"] -->|"HTTP, внутри кластера"| P["под notes"]
```

По умолчанию Secret лежит в том же namespace, что и Gateway, а для чужого нужен ReferenceGrant. Такую поломку ты увидишь в конце урока.

Сертификат мы выпустим сами, самоподписанный, с именем `notes.lab` в поле SAN (Subject Alternative Name: список имён, для которых сертификат годится; его и проверяют браузер и `curl`). Браузеры заранее доверяют только подписи **центра сертификации** (CA), а нашу не знают: шифрование работает, доверия нет. Чтобы `curl` поверил, ему дают этот файл ключом `--cacert`.

Долг проекта: Secret мы создаём командой из самоподписанного сертификата, и браузер ему не доверяет. В [уроке 9.4](../09-secrets-gitops/04-cert-manager-tls.md) его заменит cert-manager, который выпускает настоящие сертификаты сам.

> **Прикинь сам:** в режиме `Terminate` поды получают HTTPS или HTTP? Где обновлять сертификат?
{: .predict}

Поды получают обычный HTTP: шифрование заканчивается на Envoy. Сертификат обновляют в одном месте, в Secret, на который ссылается listener.

> **Главное:** сертификат и ключ лежат в Secret типа `kubernetes.io/tls`, listener ссылается на него через `certificateRefs`; Secret по умолчанию в namespace шлюза.
{: .key}

<details markdown="1">
<summary>Для любопытных: редирект на HTTPS и passthrough</summary>

Чтобы браузер, пришедший на порт 80, сразу перешёл на HTTPS, в HTTPRoute для listener `http` добавляют фильтр `RequestRedirect`:

```yaml
rules:
  - filters:
      - type: RequestRedirect
        requestRedirect:
          scheme: https
          statusCode: 301
```

Он отвечает клиенту `301` с адресом на HTTPS, не доходя до приложения. Расшифровка на входе, как в нашем listener `https`, называется **TLS termination**. Режим **Passthrough** (сквозной) вход не расшифровывает, а передаёт байты дальше, и сертификат держит само приложение. Такой listener (`tls.mode: Passthrough`) обслуживает TLSRoute, а не HTTPRoute: путь и заголовки входу не видны. Ссылка на чужой Secret без ReferenceGrant даёт причину `RefNotPermitted`.

</details>

### Как читать `status.conditions` на настоящем примере

Вот условия исправного HTTPRoute из `kubectl get httproute notes -n notes -o yaml` (только нужная часть):

```yaml
status:
  parents:
    - parentRef:
        name: notes-gw          # к какому Gateway относится этот блок статуса
      controllerName: gateway.envoyproxy.io/gatewayclass-controller
      conditions:
        - type: Accepted
          status: "True"        # Gateway принял маршрут
          reason: Accepted
          message: Route is accepted
        - type: ResolvedRefs
          status: "True"        # ссылки (на Service notes) найдены
          reason: ResolvedRefs
          message: Resolved all the Object references for the Route
```

- `parents`: статус пишется отдельно для каждого Gateway, и один может принять маршрут, а другой отклонить.
- `status`: строка `"True"` или `"False"` в кавычках, а не булево.
- `reason`: короткая причина в стиле `CamelCase`, её и ищут в документации. `message` это то же человеческим языком, и его текст зависит от версии контроллера.

Три частые причины при `Accepted: "False"`:

- `NoMatchingParent`: у Gateway нет listener с таким `sectionName` или портом, как в `parentRefs`;
- `NoMatchingListenerHostname`: `hostnames` маршрута не пересекаются с `hostname` listener;
- `NotAllowedByListeners`: listener запретил маршрут через `allowedRoutes`.

А если в `backendRefs` неверно названный сервис, станет `ResolvedRefs: "False"` с причиной `BackendNotFound`. В `describe` те же данные лежат в разделе `Status:`, и в практике ты отрезаешь всё до него командой `sed -n '/Status:/,$p'` («печатай от строки со `Status:` до конца»).

> **Прикинь сам:** в `Accepted` значение `"False"` с причиной `NoMatchingParent`. Какие поля маршрута проверишь?
{: .predict}

`sectionName` и порт в `parentRefs`: Gateway найден, но listener с таким именем или портом у него нет. Несовпадение `hostnames` дало бы другую причину, `NoMatchingListenerHostname`. Если же в `status` маршрута вообще нет `parents` (так ведёт себя Envoy Gateway), ищи опечатку в имени Gateway (например, `notes-gateway` вместо `notes-gw`).

> **Главное:** в `status.conditions` ищи `Accepted` и `ResolvedRefs`; опирайся на `reason`, а не на `message`.
{: .key}

### Как читать ошибки по цепочке: 404, 502, 503 и отказ

Каждый вид «не работает» указывает на своё звено, как в [уроке 2.8](../02-network/08-request-path-troubleshooting.md):

| Что видишь | Где ломается | С чего начать |
|---|---|---|
| `Connection refused`, обрыв или пустой ответ на порту 80 | до Envoy: нет проброса, NodePort не тот, Envoy не запущен | `kubectl get svc -n envoy-gateway-system`: должно быть `80:30080/TCP` |
| `404` от Envoy (пустое тело, заголовок `server: envoy`) | Envoy жив, но маршрут не подошёл | conditions HTTPRoute, `hostnames`, `parentRefs` |
| `503` | маршрут есть, но за сервисом нет готовых подов (или соединение с подом сброшено до ответа) | `kubectl get endpointslices`, метки, `targetPort` (урок 5.3) |
| `502` | Envoy дошёл до пода, но получил от него некорректный HTTP-ответ | логи приложения, `port-forward` на сервис |
| ошибка TLS (`certificate`, `SSL_ERROR_SYSCALL`) | сертификат не найден, не тот или не доверенный | conditions listener `https`, Secret |

Порядок один: идёшь сверху вниз по цепочке из схемы, пока не найдёшь первое звено, которое не отвечает.

> **Прикинь сам:** `curl` даёт `404` от Envoy, а `kubectl get pods` показывает три готовых пода. Виноват ли сервис `notes`?
{: .predict}

Скорее нет: `404` значит, что запрос дошёл до прокси, но маршрута для хоста и пути нет. Смотри conditions HTTPRoute, `parentRefs` и `hostnames`.

> **Проверь понимание:** снаружи `503`, а `kubectl get pods` показывает три пода в `Running`, но `0/1` в колонке READY. С чего начнёшь?

<details markdown="1">
<summary>Ответ</summary>

С `kubectl -n notes get endpointslices`: неготовые поды в список не попадают, и Envoy слать некуда. Дальше выясняй, почему не проходит проба готовности (урок 5.7), и сверь метки Service и `targetPort` (урок 5.3).

</details>

> **Главное:** код ответа указывает звено: отказ соединения до Envoy, `404` маршрут, `503` нет подов, `502` плохой ответ пода.
{: .key}

## Практика

Все команды выполняются на твоём компьютере с контекстом `kind-notes` (проверка: `kubectl config current-context`). Ключи `-n` (namespace) и `-o` (формат вывода) ты знаешь из уроков 5.2 и 5.3.

### Задание 1. Ingress без контроллера

**Цель:** увидеть, что объект Ingress сам по себе ничего не делает, и запомнить формат для чтения чужих кластеров.

**Предскажи:** мы создадим Ingress для `notes.lab` в кластере, где нет контроллера. Что покажет колонка ADDRESS и что ответит `curl`?

<details markdown="1">
<summary>Ответ</summary>

ADDRESS пустой, потому что никто не обработал объект. `curl` не получит ответа от приложения (на порту 80 узла kind ничего не слушает), хотя Ingress создан без ошибок.

</details>

**Шаги:**

1. Создай Ingress временным файлом. Разберём команды: `cat > файл <<'YAML' ... YAML` записывает всё между маркерами в файл (кавычки вокруг `YAML` отключают подстановки в тексте). Ключи `curl`: `-sS` (тихо, но ошибки показывать), `-m 3` (ждать не больше 3 секунд), `--resolve notes.lab:80:127.0.0.1` («считай, что `notes.lab` на порту 80 это 127.0.0.1»; так не нужно править `/etc/hosts`). Имя `notes.lab` в интернете не существует, поэтому такой приём нужен.

   ```bash
   cd ~/notes
   cat > /tmp/ingress-demo.yaml <<'YAML'
   apiVersion: networking.k8s.io/v1
   kind: Ingress
   metadata:
     name: notes-demo
     namespace: notes
   spec:
     ingressClassName: demo-class    # имя выдумано, такого контроллера у нас нет
     rules:
       - host: notes.lab
         http:
           paths:
             - path: /
               pathType: Prefix
               backend:
                 service:
                   name: notes
                   port:
                     number: 8080
   YAML
   kubectl apply -f /tmp/ingress-demo.yaml
   kubectl get ingress -n notes
   curl -sS -m 3 --resolve notes.lab:80:127.0.0.1 http://notes.lab/healthz
   ```

2. Удали демо: Ingress нужен был только для сравнения.

   ```bash
   kubectl delete -f /tmp/ingress-demo.yaml && rm /tmp/ingress-demo.yaml
   ```

**Что должно получиться:**

```text
ingress.networking.k8s.io/notes-demo created
NAME         CLASS        HOSTS       ADDRESS   PORTS   AGE
notes-demo   demo-class   notes.lab   <none>    80      5s
curl: (52) Empty reply from server
```

Текст ошибки `curl` зависит от системы и версии Docker: может быть `(52) Empty reply from server`, `(56) Recv failure: Connection reset by peer` или `(7) Failed to connect`. Главное, что ответа приложения нет.

**Как читать вывод:**

- `CLASS demo-class`: имя класса, которое мы выдумали, но контроллера с таким классом нет.
- `HOSTS notes.lab`, `PORTS 80`: правило принято как данные.
- `ADDRESS` пустой: адрес выдаёт контроллер, а его нет.
- Ошибка `curl`: на порту 80 компьютера работает только проброс kind, за ним пусто.

**Объясни себе:**

- Почему объект создался без ошибок, если контроллера нет?

<details markdown="1">
<summary>Ответы</summary>

Kubernetes проверяет только форму объекта. Что с ним делать, решает контроллер, а его нет: объект просто лежит в базе как данные.

</details>

**Типичные ошибки:**

- `Error from server (NotFound): namespaces "notes" not found`: не создан namespace из урока 5.1: `kubectl apply -f k8s/base/00-namespace.yaml`.
- `curl` не отвечает и после установки контроллера, хотя Ingress создан: проверь, что имя в `ingressClassName` совпадает с классом реального контроллера (`kubectl get ingressclass`). Ingress не проверяет и то, что Service `notes` существует: создан ли он, убедись сам (урок 5.3).

### Задание 2. Ставим Envoy Gateway

**Цель:** получить в кластере контроллер и CRD Gateway API.

**Если у тебя 8 ГБ.** Envoy Gateway и три пода `notes` вместе с kind укладываются в 8 ГБ, но впритык. Снизь нагрузку: оставь у Deployment `notes` две реплики (`kubectl scale deploy/notes -n notes --replicas=2`) и закрой браузер и IDE на время урока. Ничего другого ставить не нужно, Envoy запускается в одном экземпляре (на проде его запускают в нескольких репликах с PodDisruptionBudget, иначе единственный Envoy это точка отказа). В конце урока верни три реплики.

**Предскажи:** какие новые типы объектов появятся после установки и в каком namespace запустится контроллер?

<details markdown="1">
<summary>Ответ</summary>

Появятся CRD `gateways`, `gatewayclasses`, `httproutes` и другие из `gateway.networking.k8s.io`, а также `envoyproxies` из `gateway.envoyproxy.io`. Контроллер запустится в namespace `envoy-gateway-system`.

</details>

**Шаги:**

1. Установи манифест релиза. `kubectl apply -f <адрес>` умеет читать файл по ссылке. Ключ `--server-side` («применить на стороне сервера») нужен: обычный `apply` записывает копию манифеста в аннотацию объекта, а CRD слишком велики для аннотации (лимит 262144 байта). `kubectl wait` ждёт, пока условие выполнится: `--for=condition=Available` значит «контроллер запущен и доступен», `--timeout=5m` даёт на это пять минут.

   ```bash
   kubectl apply --server-side -f https://github.com/envoyproxy/gateway/releases/download/v1.9.2/install.yaml
   kubectl wait --timeout=5m -n envoy-gateway-system deployment/envoy-gateway --for=condition=Available
   ```

2. Проверь результат. `grep -c` считает число совпавших строк.

   ```bash
   kubectl get pods -n envoy-gateway-system
   kubectl get crd | grep -c 'gateway.networking.k8s.io'
   ```

**Что должно получиться:**

```text
NAME                            READY   STATUS    RESTARTS   AGE
envoy-gateway-7b9c8d6f5-x2k4q   1/1     Running   0          40s
```

Вторая команда напечатает число больше нуля (сколько CRD Gateway API установлено). Имя пода и хэш в нём у тебя будут другими.

**Как читать вывод:** `READY 1/1` значит «один контейнер из одного запущен», `STATUS Running` значит «работает». `ContainerCreating` значит, что образ ещё скачивается, подожди. Если `Pending` не проходит, открой раздел Events в `kubectl describe pod -n envoy-gateway-system`.

**Объясни себе:**

- Почему CRD ставятся вместе с контроллером, а не лежат в самом Kubernetes?

<details markdown="1">
<summary>Ответы</summary>

Новые типы объектов развиваются отдельно от Kubernetes. CRD описывает тип, контроллер его обрабатывает; без контроллера тип был бы бесполезен, поэтому их поставляют вместе.

</details>

**Типичные ошибки:**

- `Too long: must have at most 262144 bytes`: применили без `--server-side`: повтори с `--server-side`.
- `error: timed out waiting for the condition`: слабый диск или сеть тянут образ слишком долго: `kubectl describe pod -n envoy-gateway-system`, смотри раздел Events.

### Задание 3. Gateway и HTTPRoute

**Цель:** описать вход манифестами и получить ответ `notes` через `http://notes.lab`.

**Предскажи:** что будет, если применить только HTTPRoute без Gateway? Что покажет его статус?

<details markdown="1">
<summary>Ответ</summary>

Объект создастся, но `Accepted` не станет True: маршруту не к кому привязаться (`parentRefs` указывает на несуществующий Gateway). Трафика не будет. Ошибки от API не будет, ошибка живёт только в статусе.

</details>

**Шаги:**

1. Файл `~/notes/k8s/base/30-envoyproxy.yaml`: настройки Envoy (NodePort с фиксированными портами). Строка `externalTrafficPolicy: Cluster` нужна на кластере из трёх узлов: порты проброшены на control-plane, а под Envoy обычно стоит на worker, и при значении по умолчанию `Local` узел без своего пода такие запросы отбрасывает. Блок `patch` говорит: «возьми Service, который сам создашь, и наложи на него эти поля» (StrategicMerge это способ слияния YAML, при котором элементы списков сопоставляются по ключу слияния; для портов Service это `port`, поэтому в патче указаны port 80 и 443, и наши `nodePort` попадают именно в эти записи).

   ```yaml
   apiVersion: gateway.envoyproxy.io/v1alpha1
   kind: EnvoyProxy
   metadata:
     name: notes-proxy
     namespace: envoy-gateway-system
   spec:
     provider:
       type: Kubernetes
       kubernetes:
         envoyService:
           type: NodePort           # в kind нет облачного балансировщика
           externalTrafficPolicy: Cluster   # принимать трафик на любом узле
           patch:
             type: StrategicMerge
             value:
               spec:
                 ports:
                   - name: http-80
                     port: 80
                     nodePort: 30080   # kind пробросил его на порт 80 компьютера
                   - name: https-443
                     port: 443
                     nodePort: 30443   # и этот на 443
   ```

2. Файл `~/notes/k8s/base/31-gateway.yaml`: класс и точка входа с двумя listeners. Разделитель `---` позволяет положить два объекта в один файл.

   ```yaml
   apiVersion: gateway.networking.k8s.io/v1
   kind: GatewayClass
   metadata:
     name: eg
   spec:
     # какой контроллер обслуживает этот класс (имя закреплено в Envoy Gateway)
     controllerName: gateway.envoyproxy.io/gatewayclass-controller
     # где взять настройки Envoy: наш объект EnvoyProxy из файла 30
     parametersRef:
       group: gateway.envoyproxy.io
       kind: EnvoyProxy
       name: notes-proxy
       namespace: envoy-gateway-system
   ---
   apiVersion: gateway.networking.k8s.io/v1
   kind: Gateway
   metadata:
     name: notes-gw
     namespace: notes
   spec:
     gatewayClassName: eg          # обслуживает класс eg
     listeners:
       - name: http                # дверь 1: обычный HTTP
         protocol: HTTP
         port: 80
         hostname: notes.lab
         allowedRoutes:
           namespaces:
             from: Same            # пускаем маршруты только из namespace notes
       - name: https               # дверь 2: HTTPS
         protocol: HTTPS
         port: 443
         hostname: notes.lab
         tls:
           mode: Terminate         # TLS заканчивается на Envoy
           certificateRefs:
             - kind: Secret
               name: notes-tls     # Secret создадим в задании 4
         allowedRoutes:
           namespaces:
             from: Same
   ```

3. Файл `~/notes/k8s/base/32-httproute.yaml`: маршрут команды приложения.

   ```yaml
   apiVersion: gateway.networking.k8s.io/v1
   kind: HTTPRoute
   metadata:
     name: notes
     namespace: notes
   spec:
     parentRefs:
       - name: notes-gw           # к какому Gateway привязываемся
     hostnames:
       - notes.lab                # для какого имени сайта маршрут
     rules:
       - matches:
           - path:
               type: PathPrefix   # все пути, начинающиеся с /
               value: /
         backendRefs:
           - name: notes          # Service из урока 5.3
             port: 8080
   ```

4. Применяй и жди. Listener HTTPS пока будет с ошибкой: Secret ещё нет, это нормально, поэтому ждём только `Accepted`, а `Programmed` проверим в задании 4 после создания Secret. Разбор: `-f` можно повторять, чтобы применить сразу несколько файлов. `-o jsonpath='...'` вытаскивает из объекта только нужные поля: `{.status.parents[0].conditions[*].type}` значит «типы всех условий первого родителя». `curl -w '%{http_code}\n'` печатает только код ответа.

   ```bash
   cd ~/notes
   kubectl apply -f k8s/base/30-envoyproxy.yaml -f k8s/base/31-gateway.yaml -f k8s/base/32-httproute.yaml
   kubectl wait --for=condition=Accepted gateway/notes-gw -n notes --timeout=120s
   kubectl get gatewayclass eg
   kubectl get httproute notes -n notes -o jsonpath='{.status.parents[0].conditions[*].type}{"\n"}'
   curl -s -o /dev/null -w '%{http_code}\n' --resolve notes.lab:80:127.0.0.1 http://notes.lab/healthz
   ```

**Что должно получиться:**

```text
envoyproxy.gateway.envoyproxy.io/notes-proxy created
gatewayclass.gateway.networking.k8s.io/eg created
gateway.gateway.networking.k8s.io/notes-gw created
httproute.gateway.networking.k8s.io/notes created
gateway.gateway.networking.k8s.io/notes-gw condition met
NAME   CONTROLLER                                      ACCEPTED   AGE
eg     gateway.envoyproxy.io/gatewayclass-controller   True       20s
Accepted ResolvedRefs
200
```

`kubectl wait` ждёт, пока контроллер примет Gateway (`Accepted`); без него в `status` маршрута ещё не было бы `parents`. У HTTPRoute условия лежат глубже (в `status.parents`), поэтому `wait` по нему не работает, и мы читаем их через `jsonpath`. Если сразу после этого `curl` вернёт `000`, Envoy ещё поднимается: подожди пару секунд и повтори. `Programmed` для всего Gateway не ждём: листенер HTTPS без Secret его не даст.

**Как читать вывод:**

- `ACCEPTED True` у GatewayClass: контроллер признал класс своим.
- `Accepted ResolvedRefs`: у маршрута есть оба условия (типы). Значения смотри через `describe`: должны быть True.
- `200`: запрос прошёл всю цепочку. `000` значит, что `curl` не смог соединиться.

**Объясни себе:**

- Кто создал Service и Deployment с Envoy, если их нет в твоих манифестах?
- Что означает `from: Same` и что случится с HTTPRoute из другого namespace?

<details markdown="1">
<summary>Ответы</summary>

- Кто создал Service и Deployment с Envoy: контроллер Envoy Gateway, когда увидел твой Gateway.
- `from: Same` пускает только маршруты из namespace шлюза. Маршрут из другого namespace создастся, но получит `Accepted: False` с причиной `NotAllowedByListeners`.

</details>

**Типичные ошибки:**

- `error: timed out waiting for the condition on gateways/notes-gw`: контроллер не принял Gateway. Посмотри `kubectl describe gateway notes-gw -n notes`: причина в `Conditions`, чаще всего не установлен контроллер (задание 2) или `controllerName` в GatewayClass не совпал.
- `no matches for kind "Gateway" in version "gateway.networking.k8s.io/v1"`: CRD не установлены: вернись к заданию 2.
- `curl: (7) Failed to connect to notes.lab port 80`: Envoy ещё не запущен или порты не сошлись: `kubectl get svc -n envoy-gateway-system`, ищи `80:30080/TCP`.
- Ответ `404` с пустым телом: Envoy жив, но маршрут не подошёл: проверь `hostnames` и заголовок `Host` (при `--resolve` он верный).

### Задание 4. TLS и шаг проекта

**Цель:** включить HTTPS на Gateway и зафиксировать вход в репозитории проекта. Это шаг сквозного проекта «Заметки».

**Предскажи:** после создания Secret `notes-tls` какие условия у listener `https` станут True и почему `curl` без `--cacert` всё равно откажет?

<details markdown="1">
<summary>Ответ</summary>

Станут True `Programmed`, `Accepted` и `ResolvedRefs` (ссылка на Secret найдена). `curl` откажет с `SSL certificate problem`: сертификат самоподписанный, у системы нет причин ему доверять. Шифрование при этом работает.

</details>

**Шаги:**

1. Выпусти самоподписанный сертификат с SAN `notes.lab` (как в [уроке 2.6](../02-network/06-tls.md)) во временный каталог и создай из него Secret в namespace `notes`. Разбор `openssl req`: `-x509` выпустить сразу сертификат, а не запрос; `-newkey rsa:2048` создать новый ключ; `-nodes` не шифровать ключ паролем; `-days 365` срок; `-keyout` и `-out` куда писать; `-subj` имя владельца; `-addext` добавить SAN. `mktemp -d` создаёт временный каталог. Копия сертификата `/tmp/notes-lab.crt` нужна для проверки в `curl`, приватный ключ удаляется вместе с каталогом.

   ```bash
   T=$(mktemp -d)
   openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
     -keyout "$T/tls.key" -out "$T/tls.crt" \
     -subj "/CN=notes.lab" -addext "subjectAltName=DNS:notes.lab"
   kubectl create secret tls notes-tls -n notes --cert="$T/tls.crt" --key="$T/tls.key"
   cp "$T/tls.crt" /tmp/notes-lab.crt
   rm -rf "$T"
   ```

2. Проверь листенеры и запрос по HTTPS. Флаг `--cacert` говорит `curl` доверять именно этому сертификату. Длинная команда `kubectl get gateway` перебирает listeners (`range`) и печатает для каждого имя и статус условия `Programmed`.

   ```bash
   kubectl get gateway notes-gw -n notes -o jsonpath='{range .status.listeners[*]}{.name}{" "}{.conditions[?(@.type=="Programmed")].status}{"\n"}{end}'
   curl -s -o /dev/null -w '%{http_code}\n' --cacert /tmp/notes-lab.crt --resolve notes.lab:443:127.0.0.1 https://notes.lab/healthz
   ```

3. Зафиксируй в git. Secret в репозиторий не кладём: это известный долг (закроется в уроке 9.4).

   ```bash
   cd ~/notes
   git add k8s/base/30-envoyproxy.yaml k8s/base/31-gateway.yaml k8s/base/32-httproute.yaml
   git commit -m "k8s: вход через Envoy Gateway (Gateway API)"
   ```

4. Если в 8 ГБ-режиме ты уменьшал реплики, верни три: `kubectl scale deploy/notes -n notes --replicas=3`.

5. Когда проверки закончены, убери копию сертификата: `rm /tmp/notes-lab.crt`. Для следующих проверок HTTPS выпусти её заново или возьми из Secret.

**Что должно получиться:**

```text
secret/notes-tls created
http True
https True
200
```

**Как читать вывод:** после строки о создании Secret идут две строки `имя статус`: имя listener и статус его условия `Programmed` (True значит, что он настроен). Последняя строка это код ответа по HTTPS. Команда `openssl` при выпуске сертификата может напечатать служебные строки про ключ, они не важны.

**Объясни себе:**

- Где именно в цепочке заканчивается TLS и что идёт дальше до пода?
- Почему приватный ключ сертификата не должен попасть в git, и как долг закрывается позже?

<details markdown="1">
<summary>Ответы</summary>

- TLS заканчивается на Envoy (`mode: Terminate`): от Envoy до пода идёт обычный HTTP внутри кластера.
- Кто прочитал репозиторий, получил бы ключ и мог бы выдавать себя за сайт. Долг закроет урок 9.4: сертификатом и Secret будет управлять cert-manager, а в репозитории останутся только описания.

</details>

**Типичные ошибки:**

- `curl: (60) SSL certificate problem: self-signed certificate`: не передан `--cacert`: добавь его. Ключ `-k` отключает проверку сертификата: только на этом стенде и никогда на проде.
- `Error from server (AlreadyExists): secrets "notes-tls" already exists`: Secret уже есть: `kubectl delete secret notes-tls -n notes` и создай заново.
- `curl: (35) OpenSSL SSL_connect: SSL_ERROR_SYSCALL`: у листенера нет сертификата (Secret не найден): смотри conditions Gateway.

> Нейросеть хорошо читает `status.conditions`, но предлагает «пересоздать Gateway». Сначала открой поле, которое она назвала (`parentRefs`, `hostnames`, `backendRefs`), в своём манифесте.
{: .ai}

### Чего нет на стенде, но нужно на проде

На стенде один Envoy без запаса, HTTP без редиректа и без мониторинга. На проде добавляют: несколько реплик Envoy с PodDisruptionBudget (правило, не дающее выключить больше заданного числа подов разом, чтобы при обновлении узлов вход не пропал; разберём в 5.7), редирект с HTTP на HTTPS, явные таймауты и мониторинг доли ответов `5xx` на входе. Настоящий сертификат вместо самоподписанного тоже нужен, но его заменит cert-manager в [уроке 9.4](../09-secrets-gitops/04-cert-manager-tls.md).

## Сломай и почини

Скачай скрипт поломки и запусти один из сценариев (номер от 1 до 3, либо `random`). Скрипт не читай: причину ищи по симптомам.

```bash
curl -fsSL -o /tmp/break-5.4.sh https://raw.githubusercontent.com/distinguished-sre/learning/f832f95a417e388488a2a2e6832215e8ed474b62/devops/project/notes/break/5.4/break.sh
# сверяем отпечаток: скрипт не подменён
echo "11dce0b45de16ff637bffd8ede1d0fb1485d0f4a08fc430d9d7ef0cf4ce4e3bf  /tmp/break-5.4.sh" | sha256sum -c -
bash /tmp/break-5.4.sh random
```

Вернуть исправное состояние: `bash /tmp/break-5.4.sh fix` (безопасно запускать повторно).

### Симптом

Вход через `notes.lab` перестал работать так, как в задании 4. Что именно не так, зависит от сценария: то `404` или пустой ответ, то отказ соединения, то ошибка TLS. Приложение и Service при этом в порядке: `kubectl port-forward svc/notes 8080:8080 -n notes` отдаёт `/healthz`.

### Гипотезы

Цепочка сверху вниз, как в [уроке 2.8](../02-network/08-request-path-troubleshooting.md): имя, порт компьютера, NodePort, Envoy, Gateway `Programmed`, HTTPRoute `Accepted` и `ResolvedRefs`, endpoints Service. Какие звенья ломаются тихо, без ошибки `apply`?

### Проверки

```bash
kubectl get gateway,httproute -n notes
kubectl describe httproute notes -n notes | sed -n '/Status:/,$p'
kubectl describe gateway notes-gw -n notes | sed -n '/Status:/,$p'
kubectl get svc -n envoy-gateway-system
kubectl get secret -A | grep notes-tls
kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes
```

Здесь `sed -n '/Status:/,$p'` печатает только часть вывода от строки со словом `Status:` до конца, где лежат conditions. `grep notes-tls` в списке всех Secret всех namespace показывает, где лежит нужный.

### Исправление

<details markdown="1">
<summary>Разбор трёх сценариев</summary>

**1. HTTPRoute без Accepted.** В `kubectl get httproute -o yaml` у маршрута пустой `status` (в Envoy Gateway нет `parents`, если привязаться не к чему): в `parentRefs` опечатка в имени Gateway (например, `notes-gateway`). API такое принимает молча. Если бы Gateway нашёлся, но маршрут не подошёл, в `status` было бы `Accepted: False` с причиной `NoMatchingParent`, `NoMatchingListenerHostname` или `NotAllowedByListeners` (см. теорию). Исправление: `parentRefs[0].name: notes-gw` и `kubectl apply -f k8s/base/32-httproute.yaml`. Симптом снаружи: `404` от Envoy.

**2. Gateway без доступа снаружи.** Gateway `Programmed: True`, HTTPRoute `Accepted`, а с компьютера `curl` получает отказ или пустой ответ. Проверка `kubectl get svc -n envoy-gateway-system`: у Service Envoy NodePort не `30080` и `30443` (например, `80:31080/TCP`): в EnvoyProxy стоят другие номера (в реальной жизни это бывает и когда `nodePort` вовсе не указан: тогда номер случайный). Исправление: вернуть `nodePort: 30080` и `30443` в `30-envoyproxy.yaml`, применить, убедиться в `80:30080/TCP`. Ловушка: снаружи это выглядит как «Envoy упал», а Envoy в порядке, просто не совпали порты с пробросом kind.

**3. TLS Secret в неверном namespace.** Listener `https` в статусе: `ResolvedRefs: False`, причина `InvalidCertificateRef`, а `curl https` даёт `SSL_ERROR_SYSCALL` или `unexpected eof`. Secret `notes-tls` лежит в `default`, а Gateway в `notes` и ссылается на тот же namespace. Исправление: создать Secret в `notes` (команда из задания 4, `-n notes`) и удалить лишний. HTTP по порту 80 при этом работает, что подсказывает: проблема именно в листенере HTTPS.

</details>

Если вход не работает, первой командой выполни `kubectl describe httproute notes -n notes` и прочитай блок `Conditions`: у Gateway API ошибки видны не в выводе `apply`, а в `status.conditions`.

## ИИ в помощь

Нейросеть быстро объясняет поля Gateway API и читает статусы, но она не видит твой кластер, а про версии Gateway API и Envoy Gateway может помнить старое. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** разобрать `status.conditions`.

```text
Я учу Gateway API. Вот вывод kubectl get httproute notes -n notes -o yaml (блок status):
<вставь вывод>
Объясни по полям, что значат Accepted и ResolvedRefs, какая причина (reason) и какое поле манифеста
надо проверить. Дай не больше трёх проверок от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей кодов из теории и открой поле, которое назвала нейросеть, в своём манифесте. Типичная ошибка: она предлагает «пересоздать Gateway», хотя причина в одной строке `parentRefs`.

**Задача:** найти звено цепочки по коду ответа.

```text
Через вход в кластер curl отвечает <вставь код ответа и тело>. Цепочка: порт компьютера, NodePort узла,
Envoy, маршрут HTTPRoute, Service, поды. Скажи, на каком звене искать причину и какие команды kubectl
выполнить по порядку.
```
{: .wrap}

**Проверь ответ:** сопоставь с таблицей «404, 502, 503 и отказ». Типичная ошибка: нейросеть лечит приложение при `404`, хотя это ответ самого Envoy о том, что маршрута нет.

**Задача:** перевести Ingress в HTTPRoute.

```text
Вот мой Ingress: <вставь манифест>. Перепиши его в Gateway API: Gateway с listener на порту 80
и HTTPRoute. Имена и сервисы не меняй. Отдельно перечисли аннотации, которые не переносятся.
```
{: .wrap}

**Проверь ответ:** примени с `kubectl apply --dry-run=server -f` и прочитай conditions после применения. Типичная ошибка: нейросеть оставляет `ingressClassName` или аннотации ingress-nginx, а в `parentRefs` пишет имя шлюза, которого нет.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Reverse proxy (обратный прокси) | Программа-посредник, которая принимает запросы снаружи и передаёт их нужному серверу внутри |
| Контроллер (controller) | Программа в кластере, которая читает объекты и настраивает реальную работу |
| Ingress | Старый объект «хост и путь ведут в Service», без контроллера бесполезен |
| IngressClass, `ingressClassName` | Имя контроллера, которому адресован Ingress |
| Аннотация (annotation) | Поле-заметка в объекте, которое читает конкретный контроллер, у каждого свои |
| Gateway API | Новый стандарт описания входа: GatewayClass, Gateway, HTTPRoute |
| GatewayClass | Какой контроллер обслуживает шлюзы |
| Gateway | Точка входа: порты, имена хостов, сертификаты |
| Listener | Одна «дверь» шлюза: порт плюс протокол плюс имя хоста |
| HTTPRoute | Маршрут: для какого хоста и пути в какой Service отправлять запрос |
| `parentRefs` | Поле маршрута: к какому Gateway он привязывается |
| `allowedRoutes` | Поле listener: чьи маршруты пускать |
| Condition (условие) | Запись статуса «тип, True/False, причина»: `Accepted`, `Programmed`, `ResolvedRefs` |
| CRD | Способ научить Kubernetes новому типу объектов |
| Envoy, Envoy Gateway | Прокси и контроллер, который настраивает его по объектам Gateway API |
| EnvoyProxy | Объект с настройками Envoy (например, тип Service) |
| NodePort | Порт (30000-32767) на каждом узле, через который сервис виден снаружи |
| TLS termination | Расшифровка HTTPS на входе, дальше до пода идёт обычный HTTP |
| Secret типа `kubernetes.io/tls` | Объект с сертификатом (`tls.crt`) и ключом (`tls.key`) |
| ReferenceGrant | Разрешение ссылаться на объект из другого namespace |
| Канареечный релиз (canary) | Новая версия получает малую долю запросов, пока её проверяют |
| `weight` | Вес бэкенда в HTTPRoute: доля запросов = вес / сумма весов |
| Маршрутизация | Решение, куда отправить запрос по имени сайта и пути |
| SAN | Список имён внутри сертификата, для которых он годится |
| CA (центр сертификации) | Организация, чью подпись на сертификатах заранее признают браузеры |
| Самоподписанный сертификат | Сертификат, подписанный его владельцем: шифрует, но доверия не даёт |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

Кластер в этой редакции не запускался. Манифесты Gateway API и Envoy проверены статически (`kubeconform -strict -ignore-missing-schemas`: у CRD Gateway API и Envoy Gateway схем нет, поэтому они пропускаются и синтаксис проверен только как YAML). Вывод команд оставлен по документации и знанию версий, имена, хэши и время условные. Скрипт поломок проверен `shellcheck`, но не запускался.

- kind: v0.33.0
- Kubernetes: 1.36.4 (узел kind; матрица Envoy Gateway v1.9 поддерживает 1.33-1.36)
- kubectl: 1.37.1
- Gateway API: v1.6.1 (CRD входят в манифест Envoy Gateway)
- Envoy Gateway: v1.9.2 (`kubectl apply --server-side`, без Helm)
- OpenSSL из Ubuntu 26.04 LTS и 24.04
- ingress-nginx: проект архивирован в марте 2026, в курсе не используется; живые кластеры мигрируют на Gateway API (утилита ingress2gateway)

## Итог урока: ты умеешь

- [ ] умею объяснить, чем общий вход лучше NodePort и LoadBalancer на каждый сервис
- [ ] умею объяснить, почему объект Ingress без контроллера не пропускает трафик
- [ ] умею назвать причины, по которым Gateway API заменяет Ingress, и роли GatewayClass, Gateway, HTTPRoute
- [ ] умею установить Envoy Gateway v1.9.2 через `kubectl apply --server-side`
- [ ] умею описать вход в кластер манифестами Gateway и HTTPRoute для `notes.lab`
- [ ] умею выпустить TLS Secret командой и подключить его к listener HTTPS
- [ ] умею читать `status.conditions` Gateway и HTTPRoute и находить причину 404 и отказа соединения
- [ ] умею пройти цепочку «хост -> NodePort -> Envoy -> Service -> под» при диагностике

**Дальше:** [Урок 5.5: Хранилище и StatefulSet: PostgreSQL в кластере](05-storage-statefulset-postgres.md)
