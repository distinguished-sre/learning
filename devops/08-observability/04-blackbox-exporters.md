---
layout: lesson
title: "Проверки снаружи: blackbox и exporters"
topic: 8
lesson: "8.4"
time: "3 ч"
---

## Зачем это нужно

Приложение может честно показывать `up == 1` и счётчики запросов, а пользователь при этом видит ошибку: истёк сертификат ([урок 2.6](../02-network/06-tls.md)), не стартовал nginx перед приложением ([урок 2.5](../02-network/05-nginx.md)), DNS указывает не туда ([урок 2.3](../02-network/03-dns.md)), порт закрыт файрволом ([урок 2.7](../02-network/07-firewall.md)). Вот истёкший сертификат:

```text
Что показывает приложение о себе:      всё в порядке, запросы считаются
Что видит пользователь в браузере:     «Ваше соединение не защищено: срок действия сертификата истёк»
```

Приложение не врёт: оно живо, просто до него никто не может дойти. `/metrics` ([8.2](02-prometheus-basics.md)) это взгляд изнутри. Проверка снаружи (blackbox monitoring, «чёрный ящик»: что внутри, не знаем, смотрим на результат) делает то же, что пользователь: находит адрес по имени, открывает соединение, проходит TLS, шлёт HTTP-запрос и смотрит на ответ.

На работе это первый алерт при настоящей аварии: он ловит «всё зелёное, а сайта нет». Ещё тебе понадобятся exporters (экспортёры), маленькие программы-переводчики для тех, кто сам не умеет отдавать `/metrics`, как node_exporter и cAdvisor из [урока 8.2](02-prometheus-basics.md).

Шаг проекта: в `monitoring/` появляется blackbox_exporter на порту 9115 (порты были в [уроке 2.2](../02-network/02-ports-tcp-ssh.md)) с тремя модулями, и Prometheus начинает проверять `https://notes.lab` снаружи. Модуль это заготовка правил проверки, например «успех только при ответе 2xx и по TLS».

## Что нужно знать

- [Урок 8.2: Prometheus и /metrics](02-prometheus-basics.md): цель сбора (target), `prometheus.yml`, метрика `up`, сеть `notes-net` в стенде мониторинга.
- [Урок 8.3: PromQL](03-promql.md): язык запросов к Prometheus; `avg_over_time` (среднее значение ряда за окно времени), агрегации, чтение результата запроса.
- [Урок 8.1: SLI и SLO](01-observability-slo.md): доступность (доля времени или запросов, когда сервис отвечает) как показатель качества, зачем нужен взгляд пользователя.
- [Урок 2.4: HTTP и curl](../02-network/04-http.md): коды ответов, `curl -w`.
- [Урок 2.6: TLS](../02-network/06-tls.md): сертификат, срок, цепочка доверия, самоподписанный сертификат.
- [Урок 2.8: путь запроса](../02-network/08-request-path-troubleshooting.md): слои DNS, порт, TLS, HTTP.
- [Урок 4.6: Compose, nginx и TLS](../04-docker/06-compose-nginx-tls.md): сервисы `proxy`, `notes`, `db`, сеть `notes-net`, каталог `deploy/tls`.
- Если хочешь разобрать основы на другом стенде, см. [Экспортёры](../../monitoring/02-metrics/03-exporters.md) в курсе «Мониторинг и SRE».

## Картина целиком

Представь ресторан. Повар на кухне знает, что плита горит и продукты есть: это метрики изнутри. Но гость не заходит на кухню, он должен найти ресторан, открыть дверь и получить блюдо. Всё это проверит «тайный покупатель», который делает то же, что гость, и записывает, получилось ли и за сколько. blackbox_exporter это такой тайный покупатель.

```mermaid
flowchart TB
    %% look watch: P1 P2 B | app: A1 A2 | net: NG
    subgraph IN["ВНУТРИ: whitebox, урок 8.2"]
        P1["Prometheus"] -->|"напрямую по notes-net"| A1["notes:8080/metrics"]
    end
    subgraph OUT["СНАРУЖИ: blackbox, этот урок"]
        P2["Prometheus"] -->|"/probe?target=URL"| B["blackbox:9115"]
        B -->|"DNS, порт 443, TLS"| NG["nginx"]
        NG --> A2["приложение"]
        B -->|"probe_success и другие метрики"| P2
    end
```

В верхнем блоке Prometheus ходит к приложению напрямую и не видит nginx, TLS и DNS. В нижнем он сам ничего не проверяет, а просит blackbox: «проверь этот адрес вот таким способом». В ответ приходят обычные метрики, и с ними можно делать всё из [8.3](03-promql.md): запросы, доли, алерты.

## Теория

### Изнутри и снаружи

Это два разных источника правды: что процесс думает о себе и что видит пользователь.

- **whitebox** (белый ящик): приложение само отдаёт внутренние метрики, тот самый `/metrics`. Показывает причины: очередь, ошибки, время запросов к базе.
- **blackbox** (чёрный ящик): внешний наблюдатель делает запрос и смотрит на результат. Показывает симптом: работает или нет, как быстро, когда истекает сертификат.

Например, nginx перезапустили с ошибкой в конфиге. Приложение живо, и `up{job="notes"}` равен 1. Пользователь получает отказ.

> **Прикинь сам:** пользователи получают отказ, а счётчики ошибок 5xx в метриках приложения не растут. Почему?
{: .predict}

Prometheus берёт метрики напрямую с `notes:8080`, минуя nginx. Запросы пользователей до приложения не доходят, поэтому считать ему нечего. Заметит это только проверка по тому же адресу, что и у пользователя: `https://notes.lab`.

Нужны оба взгляда. Алерт «сайт недоступен» берут из blackbox, потому что он не зависит от мнения приложения о себе, а причину ищут по whitebox-метрикам.

> **Главное:** whitebox показывает причины, blackbox показывает симптом, и алерт «сайт недоступен» берут из blackbox.
{: .key}

### Как работает blackbox_exporter

blackbox_exporter (дальше blackbox) это отдельный сервис, который сам по себе ничего не собирает. Prometheus обращается к нему так:

```text
http://blackbox:9115/probe?target=https://notes.lab/healthz&module=http_2xx_tls
```

Здесь `target` это что проверять, а `module` как проверять. В ответ приходят метрики одного прохода проверки (пробы):

- `probe_success`: 1 или 0, итог проверки;
- `probe_duration_seconds`: сколько заняла вся проверка;
- `probe_http_status_code`: код ответа;
- `probe_http_ssl`: был ли TLS;
- `probe_ssl_earliest_cert_expiry`: время истечения самого раннего сертификата в цепочке (Unix time, секунды с 1 января 1970);
- `probe_dns_lookup_time_seconds`: время DNS;
- `probe_http_duration_seconds{phase="..."}`: разбивка по фазам `resolve`, `connect`, `tls`, `processing`, `transfer`.

Модули описывают в `blackbox.yml`: какой тип проверки (`http`, `tcp`, `icmp` то есть ping, `dns`, `grpc`), какие коды считать успехом, нужен ли TLS. Это имя набора правил, а не программный модуль.

Если все шаги прошли и код 2xx, будет `probe_success 1`, иначе 0.

Осторожно: `probe_success 0` значит «проба не прошла», а не «сайт лежит». Виноваты могут быть модуль, недоверенный сертификат или сеть между blackbox и целью. Поэтому красную пробу сначала разбирают по отладочному выводу (`debug=true`).

> **Главное:** blackbox ничего не собирает сам, а проверяет адрес из параметра `target` модулем из параметра `module` и отдаёт результат метриками.
{: .key}

### Из чего состоит одна проба: DNS, порт, TLS, HTTP

Слова «сайт не открывается» скрывают минимум четыре разные поломки. Если знать шаги пробы, красный цвет превращается в адрес: «сломалось на третьем».

```mermaid
flowchart TD
    %% look bad: E1 E2 E3 E4 | ok: S5
    S1["Шаг 1: DNS<br>notes.lab → 127.0.0.1<br>фаза resolve"] -->|ok| S2["Шаг 2: TCP<br>соединение на порт 443<br>фаза connect"]
    S1 -.->|"не нашёл имя"| E1["no such host"]
    S2 -->|ok| S3["Шаг 3: TLS<br>рукопожатие, проверка сертификата<br>фаза tls"]
    S2 -.->|"порт закрыт или тишина"| E2["connection refused<br>или таймаут"]
    S3 -->|ok| S4["Шаг 4: HTTP<br>GET /healthz<br>фаза processing"]
    S3 -.->|"просрочен или чужой"| E3["x509: certificate ..."]
    S4 -->|ok| S5["Шаг 5: чтение тела ответа<br>фаза transfer"]
    S4 -.->|"код не 2xx"| E4["probe_success 0<br>код в probe_http_status_code"]
```

Сплошные стрелки это успешный путь, пунктирные места отказа. Следующий шаг не начинается, пока не удался предыдущий, а названия фаз совпадают с метками `probe_http_duration_seconds`. Все пять серий есть сразу с нулём и заполняются по мере прохождения.

Допустим, `probe_success 0`, а `probe_http_status_code` равен 0. Код ответа появляется только на шаге 4, значит, до него проба не дошла. По фазам: `resolve` больше нуля, а `connect` и `tls` равны 0, их blackbox записывает только после того, как установлено готовое соединение вместе с TLS. Отказ на TCP или TLS, и по нулям их не различить.

| Где остановилась проба | Что видно в фазах | Где искать |
|---|---|---|
| DNS: имя не найдено | все фазы 0 или почти 0 | `debug=true`: `no such host`; `/etc/hosts`, `extra_hosts` |
| TCP: порт закрыт или тишина | `connect`, `tls`, `processing`, `transfer` равны 0 | `debug=true`: `connection refused` или таймаут; `nc -z notes.lab 443`, контейнер `proxy` |
| TLS: сертификат не принят | `connect`, `tls` и дальше равны 0, `nc -z` проходит | `debug=true`: `x509: ...`; срок и цепочка сертификата |

Таблица ориентировочная: какие фазы заполнены при отказе, зависит от версии blackbox. Нули говорят лишь, что до запроса проба не дошла, а слой называет текст ошибки в `debug=true`.

> **Прикинь сам:** `resolve` больше 0, `connect` и `tls` равны 0, порт 443 открыт. С какого слоя начнёшь?
{: .predict}

С TLS: сертификат просрочен, выписан на другое имя или проверяющий ему не доверяет. В логе `debug=true` будет причина вида `x509: ...`.

> **Главное:** проба идёт по шагам DNS, TCP, TLS, HTTP, нулевые фазы говорят лишь «до запроса не дошли», а слой отказа называет `debug=true`.
{: .key}

Как превратить красную пробу в понятный показатель?

### Как читать результат пробы: одна красная и доля за окно

Одна красная проба ещё не авария: сеть могла моргнуть на секунду. Будить человека по каждой такой значит заработать усталость от алертов ([8.1](01-observability-slo.md)).

`probe_success` принимает значения 1 и 0 каждые 15 секунд, поэтому по нему считают среднее за окно: `avg_over_time(probe_success[5m])`, то есть долю удачных проб. За 5 минут набирается 20 проб. Две красные дают 18 / 20 = 0.9. В алертах ещё требуют, чтобы плохое состояние держалось какое-то время (поле `for`, [урок 8.5](05-alertmanager.md)).

Само 0.9 не говорит, шли красные подряд (одна короткая поломка) или вперемешку с зелёными (дрожащая сеть). Поэтому на график выводят и `probe_success`, и среднее:

<div class="viz" data-viz="chart" data-onoff="true" data-level="warning" data-type="line" data-x="0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19" data-series='[{"name":"сайт отвечает","values":[1,1,1,1,1,1,1,0,0,1,1,1,1,1,1,1,1,1,1,1],"unit":""}]' data-x-label="Номер пробы (каждые 15 с)" data-y-label="probe_success" data-unit="" data-explain="Две красные пробы подряд из двадцати: среднее за окно 0.9, а на графике видна одна короткая поломка."></div>

Эта доля не равна SLI из 8.1. SLI по запросам учитывает настоящих пользователей, а проба это один искусственный запрос раз в 15 секунд. Ночью она может быть единственным сигналом, но SLI не заменяет.

> **Главное:** решение принимают по доле удачных проб за окно, `avg_over_time(probe_success[5m])`, а не по одной красной.
{: .key}

### Срок сертификата: алерт на «заранее»

Истёкший сертификат ломает сайт целиком, а срок известен заранее, поэтому это самая обидная авария. Нужен алерт, который напомнит за недели.

Blackbox читает поле «действителен до» и отдаёт его в `probe_ssl_earliest_cert_expiry` как Unix time. Функция `time()` в PromQL возвращает текущее время в тех же секундах, так что разность это остаток, а деление на 86 400 даёт дни. «Earliest» значит, что из присланных сервером сертификатов берётся тот, что кончится первым. Алерт ставят на порог, например 14 дней: `(probe_ssl_earliest_cert_expiry - time()) / 86400 < 14`.

Ситуация из начала урока в метриках выглядит так:

```text
Изнутри (метрики приложения, scrape notes:8080)
up{job="notes"}                                 1
notes_http_requests_total{status="200"}         48213

Снаружи (проба https://notes.lab/healthz через blackbox:9115)
probe_success                                   0
probe_http_status_code                          0
probe_ssl_earliest_cert_expiry - time()         -86400   (сертификат истёк вчера)
```

Изнутри всё зелёное, снаружи проба упала на TLS, и отрицательный остаток срока сразу называет причину.

<div class="viz" data-viz="ui-stat" data-title='Та же ситуация на панели' data-stats='[{"title":"up{job=\"notes\"}","value":1,"color":"green","sub":"изнутри"},{"title":"probe_success","value":0,"color":"red","sub":"снаружи"},{"title":"До конца сертификата","value":-86400,"unit":"с","color":"red","sub":"истёк вчера"}]'></div>

Сравни первые две плитки: если зелёная только внутренняя, ищи проблему на пути пользователя к сервису.

> **Прикинь сам:** `probe_ssl_earliest_cert_expiry - time()` равно 2 592 000. Сколько это дней и стоит ли срабатывать алерту с порогом 14 дней?
{: .predict}

2 592 000 / 86 400 = 30 дней. Порог 14 дней не достигнут, алерт молчит и сработает через 16 дней.

Осторожно: `probe_success` остаётся зелёным до самого последнего дня срока. Он ловит уже случившееся, поэтому для срока нужен свой алерт «заранее».

> **Главное:** срок сертификата считают как `probe_ssl_earliest_cert_expiry - time()` и алертят за недели, а не по `probe_success`.
{: .key}

Откуда лучше проверять?

### Откуда проверять и какой запрос посылать

В нашем стенде blackbox стоит в той же сети Docker, что и приложение. Он видит путь «nginx, TLS, приложение», но не видит провайдера, внешний DNS и файрвол на границе. Настоящую внешнюю проверку ставят в другом месте: в другом ЦОД или облаке, иногда в нескольких.

Запрос должен быть безопасным и дешёвым, ведь пробы идут круглые сутки: `GET /healthz` каждые 15 секунд это около 5 760 запросов в сутки. Проба `POST /notes` оставила бы за сутки столько же мусорных заметок.

Зелёный `/healthz` говорит только, что приложение отвечает на этот адрес. Запись заметок может быть сломана. Для зависимостей берут `/readyz` или отдельный GET-адрес, который ничего не меняет.

> **Главное:** проба видит только то, что видно с её места, и шлёт безопасные запросы без побочных эффектов.
{: .key}

### Multi-target pattern: relabeling

Обычно Prometheus ходит за метриками на адрес из `targets`. Здесь нужно ходить всегда на blackbox, а адрес сайта передавать параметром. Подменяют это правилами relabeling: они переписывают метки цели до сбора.

У каждой цели есть служебные метки. `__address__` это адрес, куда идти (сначала значение из `targets`). Метка `__param_имя` превращается в параметр URL. Метки с двумя подчёркиваниями в начале в готовые метрики не попадают. Три правила:

```yaml
scrape_configs:
  - job_name: blackbox
    metrics_path: /probe
    params:
      module: [http_2xx_tls]
    static_configs:
      - targets:
          - https://notes.lab/healthz
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target     # цель уходит в ?target=
      - source_labels: [__param_target]
        target_label: instance           # в метриках instance = проверяемый URL
      - target_label: __address__
        replacement: blackbox:9115       # реально ходим в blackbox
```

Что станет с метками:

| Метка | До правил | После правил |
|---|---|---|
| `__address__` | `https://notes.lab/healthz` | `blackbox:9115` |
| `__param_target` | нет | `https://notes.lab/healthz` |
| `instance` | нет (без правил взялась бы из `__address__`) | `https://notes.lab/healthz` |

Порядок важен: подменишь `__address__` раньше копирования, и адрес цели потеряется. Без правила 2 все цели получат `instance="blackbox:9115"`, и ты не отличишь их друг от друга.

<div class="viz" data-viz="flow" data-steps='[{"title":"Цель в targets","text":"`https://notes.lab/healthz`: так записан проверяемый адрес, а `__address__` пока равен ему же."},{"title":"Правило 1","text":"`__param_target = https://notes.lab/healthz`: адрес копируется в параметр URL `?target=`."},{"title":"Правило 2","text":"`instance = https://notes.lab/healthz`: в метриках экземпляром будет проверяемый URL."},{"title":"Правило 3","text":"`__address__ = blackbox:9115`: только теперь реальный адрес подменяется на blackbox."},{"title":"Итоговый запрос","text":"`http://blackbox:9115/probe?module=http_2xx_tls&target=https://notes.lab/healthz`"}]'></div>

> **Прикинь сам:** что будет, если убрать правило 1 (копирование `__address__` в `__param_target`)?
{: .predict}

Blackbox не получит `target`, не узнает, что проверять, и вернёт ошибку о пропущенном параметре.

Осторожно: `module` пишут не на уровне job, а внутри `params:`, и это список: `module: [http_2xx_tls]`.

> **Главное:** три правила relabeling переносят адрес в `?target=`, в `instance` и подменяют `__address__` на blackbox, строго в этом порядке.
{: .key}

Какие цели стоит проверять?

### Что проверять и как выбирать цели

Проверок можно наделать десятки, но полезны те, что повторяют путь пользователя и помогают сузить место отказа:

| Проверка | Модуль | Что ловит |
|---|---|---|
| `https://notes.lab/healthz` | `http_2xx_tls` | DNS, порт 443, сертификат, nginx, приложение живо |
| `https://notes.lab/readyz` | `http_2xx_tls` | то же плюс готовность хранилища (БД) |
| `http://notes:8080/healthz` | `http_2xx` | приложение напрямую, без nginx (сузить место отказа) |
| `db:5432` | `tcp_connect` | порт PostgreSQL открыт (внутренняя зависимость) |

Если внешняя проба красная, а прямая зелёная, сломано что-то между пользователем и приложением. Если красные обе, смотри приложение и то, что за ним. А всё подряд не проверяй: каждая лишняя проба это нагрузка и шум.

> **Главное:** проверяют точки входа пользователя и границы слоёв: внешний адрес, прямой адрес приложения и порт зависимости.
{: .key}

> **Проверь понимание:** внешняя проба `https://notes.lab/healthz` красная, а `http://notes:8080/healthz` зелёная. Куда идти?

<details markdown="1">
<summary>Ответ</summary>

Приложение здоровое, значит смотрим слои перед ним: работает ли контейнер `proxy`, отвечает ли порт 443, не истёк ли сертификат, резолвится ли `notes.lab`, что в логе nginx. Действуй по слоям из [урока 2.8](../02-network/08-request-path-troubleshooting.md).

</details>

Как соединить внешний и внутренний взгляд?

### Как соединить оба взгляда: порядок расследования

Когда звонит алерт, нужен порядок, который сам ведёт от «плохо» к «почему». Идём от внешнего к внутреннему: плохо ли пользователю, красная ли прямая проба в обход nginx, и только потом метрики и логи приложения.

```mermaid
flowchart TD
    %% look ok: OK | bad: C D | watch: E
    A{"Внешняя проба красная?"} -->|нет| OK["Пользователю хорошо<br>ложный алерт или проблема у клиента"]
    A -->|да| B{"Мимо nginx тоже красная?"}
    B -->|нет| C["Ломается по пути<br>nginx, TLS, DNS, файрвол"]
    B -->|да| D["Ломается приложение<br>или то, что за ним"]
    D --> E["Ищи причину<br>метрики (ошибки, задержка, насыщение) и логи"]
```

Останавливайся на первом «нет»: каждый шаг исключает целый слой.

Например, красные обе пробы, а `db:5432` зелёный. Порт базы открыт, значит, дело не в сети до неё (blackbox стоит в той же сети, что и `notes`, но логин и пароль не проверяет). Идём в метрики и логи приложения и видим: запросы к базе падают из-за неверного пароля после смены секрета.

> **Главное:** идти нужно от внешнего к внутреннему и остановиться на первом «нет»: каждый шаг исключает слой.
{: .key}

А если приложение само не умеет `/metrics`?

### Exporters: метрики у тех, кто не умеет /metrics

PostgreSQL, nginx, Redis и сам Linux не отдают метрики в формате Prometheus. Exporter это маленькая программа рядом с целью: читает её внутренности (файлы, статистику, API) и публикует `/metrics`. Ты уже использовал два:

- `node_exporter` (порт 9100) читает `/proc` и `/sys` хоста: CPU, память, диск, сеть;
- `cAdvisor` (порт 8081 снаружи) читает cgroups и показывает потребление контейнеров.

Есть и другие: `postgres_exporter`, `nginx-prometheus-exporter`, `redis_exporter`. Каждый это отдельный процесс (не плагин Prometheus) со своим портом, и в `prometheus.yml` он добавляется обычным job. Например, `postgres_exporter` подключается к базе под своим логином, выполняет `SELECT` к служебным таблицам и отдаёт результат на порту 9187. Blackbox тоже exporter, но особый: он проверяет по запросу, а не отдаёт состояние одной цели.

Для своих скриптов в `node_exporter` есть textfile collector: скрипт пишет файл `.prom`, а `node_exporter` его отдаёт. Так получают метрики, например, от резервного копирования по cron.

Частые запросы к `node_exporter` (про `rate` в [8.3](03-promql.md)): загрузка процессора `1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m]))`, доступная память `node_memory_MemAvailable_bytes` (а не `MemFree`: свободную память Linux держит под кэш), диск `node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"}`.

> **Главное:** экспортёр это отдельный процесс-переводчик рядом с целью, со своим портом и своим job в Prometheus.
{: .key}

> **Проверь понимание:** чем blackbox отличается от `node_exporter`?

<details markdown="1">
<summary>Ответ</summary>

`node_exporter` публикует состояние одной цели (хоста) и отдаёт всегда одно и то же на любой запрос. Blackbox делает проверку по запросу: `target` и `module` из URL определяют, что и как проверять, и на каждый вызов он выполняет свежую проверку.

</details>

Что если на работе стоит другой мониторинг?

### Zabbix и Prometheus: коротко

Если на работе стоит Zabbix, проверки «порт открыт» и «HTTP отвечает» там делают простые проверки (simple checks) и веб-сценарии: это аналог blackbox. Главное отличие в подходе: Zabbix держит данные и триггеры у себя, а в Prometheus проверка это метрика, из которой строятся запросы, SLO и алерты на одном PromQL.

> **Главное:** проверки порта и HTTP есть и в Zabbix, и в Prometheus, но в Prometheus результат пробы такая же метрика, как все остальные.
{: .key}

## Практика

Все команды выполняй в каталоге `~/notes`. Перед началом: основной стек из урока 4.6 запущен (`proxy`, `notes`, `db`, сеть `notes-net`), мониторинг из 8.2 работает, в `/etc/hosts` есть `127.0.0.1 notes.lab`, сертификат лежит в `~/notes/deploy/tls/notes.crt`. Понадобится `jq` ([урок 1.2](../01-linux/02-text-pipes.md)); если её нет: `sudo apt install jq`.

### Задание 1. Запустить blackbox_exporter и дёрнуть его вручную

**Цель:** поднять blackbox, написать модули и вызвать `/probe` руками с `debug=true`.

**Предскажи:** какие модули должны быть в `blackbox.yml`, чтобы `https://notes.lab` с самоподписанным сертификатом прошёл проверку? Что вернёт `probe_success` для модуля без указанного сертификата?

<details markdown="1">
<summary>Ответ</summary>

Нужен модуль `http` с `tls_config.ca_file`, указывающим на `notes.crt`. Модуль без доверенного сертификата вернёт `probe_success 0`: blackbox проверяет TLS так же строго, как curl без `-k`.

</details>

**Шаги:**

1. Создай конфигурацию модулей:

   ```bash
   mkdir -p monitoring/blackbox
   cat > monitoring/blackbox/blackbox.yml <<'YAML'
   modules:
     # HTTP без TLS-требований: для внутренних адресов вида http://notes:8080
     http_2xx:
       prober: http
       timeout: 5s
       http:
         valid_status_codes: []      # пусто = любой 2xx
         method: GET
         follow_redirects: true
         preferred_ip_protocol: ip4
     # HTTPS с проверкой сертификата: наш самоподписанный сертификат служит и CA
     http_2xx_tls:
       prober: http
       timeout: 5s
       http:
         valid_status_codes: []
         method: GET
         follow_redirects: true
         fail_if_not_ssl: true       # если ответ пришёл без TLS, проверка красная
         preferred_ip_protocol: ip4
         tls_config:
           ca_file: /etc/blackbox/notes.crt
     # Просто открыть TCP-порт (PostgreSQL и подобное)
     tcp_connect:
       prober: tcp
       timeout: 5s
   YAML
   ```

   Разбор `blackbox.yml`: у каждого модуля `prober` выбирает тип проверки (`http` или `tcp`), `timeout` ограничивает время. `valid_status_codes: []` значит «любой ответ 2xx считать успехом». `fail_if_not_ssl: true` делает пробу красной, если ответ пришёл без TLS. `preferred_ip_protocol: ip4` заставляет использовать IPv4, иначе Docker-сети с IPv6 часто дают долгие таймауты. `tls_config.ca_file` говорит, каким сертификатом проверять сервер: наш самоподписанный сертификат сам служит удостоверяющим центром.

2. Добавь сервис в `monitoring/compose.yml` (в раздел `services:`, рядом с остальными; сеть `notes-net` там уже подключена как внешняя):

   ```yaml
     blackbox:
       image: prom/blackbox-exporter:v0.28.0
       command:
         - --config.file=/etc/blackbox/blackbox.yml
       volumes:
         - ./blackbox/blackbox.yml:/etc/blackbox/blackbox.yml:ro
         - ../deploy/tls/notes.crt:/etc/blackbox/notes.crt:ro
       extra_hosts:
         # notes.lab внутри контейнера указывает на хост, где опубликованы 80 и 443
         - "notes.lab:host-gateway"
       ports:
         - "127.0.0.1:9115:9115"
       restart: unless-stopped
   ```

   Сервис попадёт в сеть `notes-net`: в `monitoring/compose.yml` она подключена как сеть по умолчанию (8.2). Поэтому blackbox видит `notes:8080` и `db:5432` по именам. Если вынести его в другую сеть, прямая и TCP-пробы перестанут находить цели.

   Разбор compose-блока: `image` фиксирует версию. В `volumes` два файла монтируются только для чтения (`:ro`): конфиг модулей и сертификат, чтобы контейнер не мог их менять. `extra_hosts` дописывает в `/etc/hosts` контейнера строку `notes.lab` с адресом хоста (`host-gateway`): внутри Docker имя `notes.lab` иначе неизвестно, а публикует порты 80 и 443 именно хост. `ports: "127.0.0.1:9115:9115"` открывает интерфейс blackbox только для самой машины.

3. Сначала убедись руками, что сертификат работает как CA (curl без `--cacert` вернёт `curl: (60) SSL certificate problem: self-signed certificate`), затем подними blackbox и вызови пробу:

   ```bash
   curl -sS -o /dev/null -w '%{http_code}\n' --cacert ~/notes/deploy/tls/notes.crt https://notes.lab/healthz
   docker compose -f monitoring/compose.yml up -d blackbox
   curl -s 'http://localhost:9115/probe?target=https://notes.lab/healthz&module=http_2xx_tls' \
     | grep -E '^probe_(success|http_status_code|http_ssl|duration_seconds)'
   ```

   Разбор: первая команда проверяет цепочку руками. `-sS` тихий режим, но с ошибками, `-o /dev/null` выбрасывает тело, `-w '%{http_code}\n'` печатает только код ответа, `--cacert` говорит, какому сертификату доверять ([урок 2.6](../02-network/06-tls.md)). Ожидаемый вывод: `200`. Вторая команда поднимает только сервис `blackbox`. Третья вызывает пробу, кавычки нужны, потому что `&` иначе воспринимается оболочкой как запуск в фоне; `grep -E` оставляет четыре нужные строки.

4. Отладочный режим, если что-то красное:

   ```bash
   curl -s 'http://localhost:9115/probe?target=https://notes.lab/healthz&module=http_2xx_tls&debug=true' | sed '/Metrics that would have been returned/q'
   ```

   Разбор: `debug=true` просит blackbox вместо метрик вернуть отладочный вывод из трёх блоков: журнал пробы, метрики, которые были бы отданы, и настройки модуля. Причина отказа в первом блоке, поэтому `sed` обрезает вывод на втором. Ищи строку с `level=ERROR` или слово `failed`: рядом написана причина (`err=...x509...`). По умолчанию в журнал попадают только предупреждения и ошибки, при успешной пробе блок пуст. Подробные шаги (DNS, соединение, TLS) появятся, если добавить в `command:` в compose флаг `--log.prober=debug`. Так ты определяешь слой, на котором проба остановилась (шаги из раздела «Из чего состоит одна проба»).

**Что должно получиться:**

```text
probe_duration_seconds 0.019
probe_http_ssl 1
probe_http_status_code 200
probe_success 1
```

**Как читать вывод:** `probe_success 1` итог: проверка прошла. `probe_http_status_code 200` ответ приложения, `probe_http_ssl 1` соединение было зашифровано, `probe_duration_seconds` время всей проверки (около 20 мс, у тебя будет другое число; здесь оно ориентировочное).

**Объясни себе:**
- Почему контейнеру нужен `extra_hosts` и почему не помогает запись в `/etc/hosts` хоста?
- Почему `ca_file` смонтирован только для чтения?
- Что покажет `probe_success` для модуля `http_2xx` на тот же `https://notes.lab/healthz`? Проверь и объясни.

<details markdown="1">
<summary>Короткие ответы</summary>

- `extra_hosts`: имя `notes.lab` известно только в `/etc/hosts` хоста, у контейнера свой `/etc/hosts`; `host-gateway` подставляет адрес хоста, где опубликованы 80 и 443.
- `ca_file` только для чтения: контейнеру незачем менять сертификат, доверие не должно ломаться случайной записью.
- `http_2xx` на HTTPS: `probe_success 0`, в `debug` будет `x509: certificate signed by unknown authority`, потому что в этом модуле нет `ca_file` и самоподписанный сертификат не принят.

</details>

**Типичные ошибки:**
- `no such file or directory: /etc/blackbox/notes.crt` в `debug`-выводе: файл сертификата не смонтирован или пути не совпали: проверь `../deploy/tls/notes.crt` относительно `monitoring/`.
- `x509: certificate signed by unknown authority`: используется модуль без `ca_file` (например, `http_2xx`): выбери `http_2xx_tls`.
- `yaml: unmarshal errors` при старте blackbox: отступы в `blackbox.yml`: проверь пробелами, не табами; `docker compose -f monitoring/compose.yml logs blackbox`.

### Задание 2. Подключить пробы в Prometheus и читать метрики

**Цель:** Prometheus сам проверяет `notes.lab`; ты видишь результат в PromQL.

**Предскажи:** сколько серий `probe_success` получится, если в `targets` четыре адреса, и чем они будут отличаться?

<details markdown="1">
<summary>Ответ</summary>

Четыре серии, различаются лейблом `instance` (проверяемый URL, благодаря relabeling). Если пропустить подмену `instance`, все цели получат `instance="blackbox:9115"`, и две HTTPS-пробы с одинаковыми `job` и `instance` перемешаются в одной серии.

</details>

**Шаги:**

1. Добавь три job в конец `scrape_configs` в `monitoring/prometheus/prometheus.yml` (рядом с `notes`, `node`, `cadvisor`; отступ два пробела, как у соседних):

   ```yaml
     # Проверки снаружи по HTTPS: путь пользователя через nginx
     - job_name: blackbox-https
       metrics_path: /probe
       params:
         module: [http_2xx_tls]
       static_configs:
         - targets:
             - https://notes.lab/healthz
             - https://notes.lab/readyz
       relabel_configs:
         - source_labels: [__address__]
           target_label: __param_target
         - source_labels: [__param_target]
           target_label: instance
         - target_label: __address__
           replacement: blackbox:9115
     # Проверка приложения напрямую, без nginx: сужает место отказа
     - job_name: blackbox-direct
       metrics_path: /probe
       params:
         module: [http_2xx]
       static_configs:
         - targets:
             - http://notes:8080/healthz
       relabel_configs:
         - source_labels: [__address__]
           target_label: __param_target
         - source_labels: [__param_target]
           target_label: instance
         - target_label: __address__
           replacement: blackbox:9115
     # Порт PostgreSQL (тот же шаблон relabel_configs, модуль tcp_connect)
     - job_name: blackbox-tcp
       metrics_path: /probe
       params:
         module: [tcp_connect]
       static_configs:
         - targets: [db:5432]
       relabel_configs:
         - source_labels: [__address__]
           target_label: __param_target
         - source_labels: [__param_target]
           target_label: instance
         - target_label: __address__
           replacement: blackbox:9115
   ```

2. Проверь конфиг и перезагрузи Prometheus:

   ```bash
   docker compose -f monitoring/compose.yml exec prometheus promtool check config /etc/prometheus/prometheus.yml
   docker compose -f monitoring/compose.yml restart prometheus
   ```

   `exec` запускает `promtool` внутри работающего контейнера Prometheus; в ожидаемом выводе есть строка `SUCCESS: ... is valid prometheus config file syntax`. Три job отличаются только модулем и целями, правила `relabel_configs` одинаковые (см. теорию).

3. Подожди 30 секунд и посмотри цели: `http://localhost:9090/targets`, затем запросы в `http://localhost:9090/graph`:

   ```promql
   probe_success
   ```

   ```promql
   probe_http_duration_seconds{instance="https://notes.lab/healthz"}
   ```

   ```promql
   (probe_ssl_earliest_cert_expiry{instance="https://notes.lab/healthz"} - time()) / 86400
   ```

   ```promql
   avg_over_time(probe_success{job="blackbox-https"}[5m])
   ```

**Что должно получиться:**

```text
probe_success{instance="https://notes.lab/healthz", job="blackbox-https"}   1
probe_success{instance="https://notes.lab/readyz", job="blackbox-https"}    1
probe_success{instance="http://notes:8080/healthz", job="blackbox-direct"}  1
probe_success{instance="db:5432", job="blackbox-tcp"}                       1
```

Разбор запросов. `probe_success` без условий выводит все серии с этим именем: по одной на каждую проверяемую цель. Запрос с фигурными скобками `{instance="https://notes.lab/healthz"}` оставляет только те серии, у которых метка совпадает с текстом (это селектор из [8.3](03-promql.md)). Третий запрос вычитает из срока истечения текущее время (`time()`) и делит на 86 400: получается число дней до окончания сертификата, формулу ты видел в теории. Четвёртый считает среднее значение за последние пять минут.

**Как читать вывод:** каждая проверяемая цель это отдельная серия, различаются метки `instance` и `job`. Значение 1 означает «проба прошла». Третий запрос вернёт число дней до истечения сертификата (около 364, число ориентировочное: у тебя оно зависит от даты выпуска). Четвёртый запрос даёт долю успешных проверок за 5 минут, у здорового стека 1.

**Объясни себе:**
- Чем `up{job="blackbox-https"}` отличается от `probe_success{job="blackbox-https"}`? Что каждая метрика говорит?
- Зачем `avg_over_time(probe_success[5m])`, если можно смотреть `probe_success`?
- Почему `blackbox-direct` и `blackbox-https` вынесены в разные job?

**Типичные ошибки:**
- `Error loading config ... field module not found in type config.ScrapeConfig`: `module` написан на уровне job, а не внутри `params`: перенеси в `params: module: [...]`.
- Все серии с `instance="blackbox:9115"`: нет правила `source_labels: [__param_target]` -> `instance`: добавь.
- Target в состоянии DOWN и `connection refused` на `blackbox:9115`: blackbox не в сети `notes-net` или не запущен: `docker compose -f monitoring/compose.yml ps blackbox`.
- `probe_success 0` при рабочем `curl` с хоста: контейнер не резолвит `notes.lab` или не доверяет сертификату: смотри `debug=true`.

### Задание 3. Шаг проекта: проверки «Заметок» снаружи под контролем git

**Цель:** зафиксировать blackbox в репозитории и убедиться, что проверка красная при настоящем отказе.

**Предскажи:** остановим только `notes` (приложение). Какие из четырёх проб станут красными, какие останутся зелёными? Потом остановим только `proxy`: как изменится картина?

<details markdown="1">
<summary>Ответ</summary>

Без `notes`: красными станут `notes.lab/healthz` (nginx вернёт 502), `notes.lab/readyz` и прямая проба `notes:8080` (контейнера нет, имя не резолвится). Зелёной останется TCP-проба `db:5432`. Без `proxy`: красные обе HTTPS-пробы (порт 443 закрыт), зелёные прямая `notes:8080` и `db:5432`. По сочетанию красных и зелёных видно, какой слой упал.

</details>

**Шаги:**

1. Убедись, что стек здоров, и все четыре пробы равны 1 (запрос `min(probe_success)` должен дать 1; `min` берёт наименьшее значение среди всех проб, так что одна красная проба даст 0).

2. Останови приложение и через 40 секунд посмотри пробы:

   ```bash
   docker compose stop notes
   sleep 40
   curl -s 'http://localhost:9090/api/v1/query?query=probe_success' \
     | jq -r '.data.result[] | "\(.metric.instance) \(.value[1])"'
   docker compose start notes
   ```

3. То же для `proxy` (`docker compose stop proxy`, пауза, тот же запрос, `docker compose start proxy`). Сверь с предсказанием.

   Заодно проверь, что `/metrics` снаружи закрыт (из 8.2): `curl -s --cacert ~/notes/deploy/tls/notes.crt -o /dev/null -w '%{http_code}\n' https://notes.lab/metrics` должен дать `403`, а проба `/healthz` при этом остаётся зелёной. Prometheus ходит за метриками напрямую на `notes:8080`, ему этот запрет не мешает.

4. Зафиксируй в git:

   ```bash
   git add monitoring/blackbox/blackbox.yml monitoring/compose.yml monitoring/prometheus/prometheus.yml
   git commit -m "Add blackbox_exporter probes for notes.lab"
   ```

**Что должно получиться:**

```text
https://notes.lab/healthz 0
https://notes.lab/readyz 0
http://notes:8080/healthz 0
db:5432 1
```

Это вывод для остановленного `notes`. Порядок строк может отличаться.

**Как читать вывод:** вывод ориентировочный, на живом стенде он не снимался. Каждая строка это `instance` и значение `probe_success`. После остановки `notes` внешние пробы и прямая красные: nginx работает, но приложение за ним нет. `db:5432` зелёный: база жива. После `start` через минуту всё снова 1.

**Объясни себе:**
- Как по одной картине красных и зелёных определить слой отказа?
- Почему внешний алерт должен опираться на HTTPS-пробу, а не на прямую?

**Типичные ошибки:**
- Значения остались 1 после `stop`: не подождал минимум один интервал (15 секунд) плюс timeout: подожди ещё 30 секунд.

## Сломай и почини

Скрипт что-то ломает в настройке проверок или стеке. Перед запуском посмотри, какие команды он выполняет (`grep -nE 'sed|cp|mv|rm|docker' /tmp/break-8.4.sh`): читать весь файл не нужно, диагностика и есть упражнение. Он правит только `monitoring/blackbox/blackbox.yml` (сценарий 1), `monitoring/prometheus/prometheus.yml` (сценарий 2) или останавливает контейнер `proxy` (сценарий 3), исходные файлы сохраняет рядом с суффиксом `.before-break`. Запускай без `sudo`.

```bash
cd ~/notes
curl -fsSL -o /tmp/break-8.4.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/8.4/break.sh
grep -nE 'sed|cp|mv|rm|docker' /tmp/break-8.4.sh
bash /tmp/break-8.4.sh 1
```

Сценарии `1`, `2`, `3` проходи по одному: запусти, подожди минуту, найди причину, затем `bash /tmp/break-8.4.sh fix` и следующий. В конце `rm /tmp/break-8.4.sh`. Твоя задача вернуть все четыре пробы в 1.

### Симптом

В Prometheus одна или несколько проб показывают `probe_success 0` (или ряд пропал, а цель в Targets DOWN), хотя приложение живо (`docker compose ps`), а в браузере сайт открывается или, наоборот, не открывается.

### Гипотезы

Составь список до того, как что-то менять. Например:

- сертификат не принят: истёк, не тот, blackbox ему не доверяет;
- в job указан модуль, которого нет, или модуль не подходит цели;
- цель недоступна из сети контейнера blackbox (имя не резолвится, порт закрыт);
- отказал слой между пользователем и приложением (nginx, порт), а приложение живо.

### Проверки

1. Какая проба красная и какие зелёные: `probe_success`. По сочетанию определи слой.
2. Отладочный вывод blackbox для красной цели: `curl -s 'http://localhost:9115/probe?target=<URL>&module=<модуль>&debug=true' | sed '/Metrics that would have been returned/q'`. Ищи слова `x509`, `no such host`, `connection refused`. Если модуль неизвестен, смотри ответ `curl -i ...`: HTTP 400 и текст `Unknown module`.
3. Лог blackbox: `docker compose -f monitoring/compose.yml logs --tail 30 blackbox`.
4. Та же проверка руками с хоста (`curl --cacert`) и состояние стека: `docker compose ps`.

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**Сценарий 1: `probe_success 0` из-за TLS.** Из модуля `http_2xx_tls` убран `tls_config` с `ca_file`. В `debug` виден `x509: certificate signed by unknown authority`. Ту же картину дали бы перевыпущенный сертификат (смонтирован не тот файл) или истёкший (`x509: certificate has expired`). Починка: верни `tls_config.ca_file: /etc/blackbox/notes.crt`, проверь, что монтируется актуальный файл, перезапусти blackbox (`docker compose -f monitoring/compose.yml restart blackbox`). Не лечи это `insecure_skip_verify: true`: проба перестанет видеть проблемы сертификата, ради которых она нужна.

**Сценарий 2: неверный module.** В job `blackbox-https` вместо `http_2xx_tls` написано `http_2xx_tsl` (опечатка). На неизвестный модуль blackbox отвечает HTTP 400, для Prometheus это неудачный сбор: цель в Status - Targets в состоянии DOWN с ошибкой `server returned HTTP status 400 Bad Request`, `up{job="blackbox-https"}` равна 0, а ряды `probe_success` и `probe_http_*` пропадают (а не становятся 0). Причину показывает тело ответа (`curl -i`: `Unknown module "http_2xx_tsl"`) или лог blackbox. Починка: в `params.module` укажи существующий модуль из `blackbox.yml`; тип модуля должен соответствовать цели (http для URL, tcp для `host:port`). Перезапусти Prometheus.

**Сценарий 3: внешняя проверка красная при живом приложении.** Остановлен `proxy`. Прямая проба `notes:8080` и `db:5432` зелёные, обе HTTPS красные. `docker compose ps` покажет, что `proxy` не запущен, а `docker compose logs proxy` объяснит причину, если он падает. Починка: `docker compose up -d proxy`. Вывод: метрики приложения не заметили бы этой аварии, а blackbox заметил.

</details>

## ИИ в помощь

Общие правила работы с ИИ-помощником собраны на странице [«ИИ-помощник»](../../load-tester/ai.md), здесь только сценарии этой темы.

**Задача:** разобрать красную пробу по фазам.

```text
Проба blackbox вернула probe_success 0, probe_http_status_code 0. В probe_http_duration_seconds resolve больше 0, а connect и tls равны 0. Порт 443 открыт. Объясни, какие шаги возможны и как отличить один от другого, и назови 3 места, где искать причину.
```
{: .wrap}

**Проверь ответ:** раз порт открыт, подозревай TLS: срок и цепочку сертификата, причину назовёт `debug=true`. Честный ответ признаёт, что по нулям фаз слой однозначно не определить. Типичная ошибка нейросетей: уверенно отправлять в DNS или советовать открыть порт, хотя по условию порт открыт.

**Задача:** написать алерт на срок сертификата.

```text
Метрика probe_ssl_earliest_cert_expiry хранит время истечения в Unix time. Напиши PromQL-выражение для алерта «до истечения меньше 14 дней» и объясни, зачем нужен отдельный алерт, если есть probe_success.
```
{: .wrap}

**Проверь ответ:** выражение вида `(probe_ssl_earliest_cert_expiry - time()) / 86400 < 14`. Сверь единицы: нейросети путают секунды и дни.

**Задача:** проверить relabeling для blackbox.

```text
Вот фрагмент prometheus.yml с job для blackbox: <вставь конфиг без паролей>. Проверь порядок правил relabel_configs, скажи, какой URL получит blackbox, и что будет в метке instance.
```
{: .wrap}

**Проверь ответ:** `__address__` в `__param_target`, затем в `instance`, и только потом подмена на `blackbox:9115`. Типичная ошибка: поменять порядок правил или писать `module` вне `params`.

## Словарик

- **blackbox monitoring**: проверка снаружи, как пользователь.
- **whitebox monitoring**: метрики, которые приложение отдаёт о себе.
- **probe**: одна проверка цели, результат отдаётся как метрики `probe_*`.
- **module**: именованный набор правил проверки в `blackbox.yml`.
- **relabeling**: переписывание меток цели до сбора.
- **exporter**: программа рядом с целью, которая превращает её состояние в `/metrics`.
- **фазы пробы**: шаги проверки по порядку (`resolve`, `connect`, `tls`, `processing`, `transfer`); нули в фазах говорят, что до запроса проба не дошла, а слой отказа называет `debug=true`.
- **`probe_ssl_earliest_cert_expiry`**: Unix-время истечения самого раннего сертификата в цепочке; `минус time()` и деление на 86 400 дают дни до истечения.
- **Unix time**: время в секундах, прошедших с 1 января 1970.
- **файрвол**: правила, пропускающие соединения только на разрешённые порты ([урок 2.7](../02-network/07-firewall.md)).
- **`avg_over_time(probe_success[5m])`**: доля удачных проб за 5 минут.

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Вопросы с пометкой «часто» задают почти на каждом собеседовании по теме урока: начни с них.

{% include interview.html %}

## Проверено на версиях

- Prometheus: v3.15.0
- blackbox_exporter: v0.28.0 (образ скачан, `--config.check` на модулях урока прошёл)
- node_exporter: v1.12.1
- cAdvisor: v0.60.6
- Docker Engine с Compose: версия из урока 4.1
- nginx: 1.30 (образ из урока 4.6)

Что проверено командами: `blackbox_exporter --config.check` для `blackbox.yml` и `promtool check config` для job из задания 2. Что не запускалось: сами пробы на живом стенде (числа в выводе ориентировочные) и `break.sh` (проверен `shellcheck` и чтением).

## Итог урока: ты умеешь

- [ ] объяснить разницу между whitebox и blackbox и сказать, какой из них поднимает алерт «недоступно»;
- [ ] описать модули в `blackbox.yml` для HTTP, HTTPS с проверкой сертификата и TCP;
- [ ] подключить цели в Prometheus через `relabel_configs` и проверить `probe_success`;
- [ ] вызвать `/probe` вручную с `debug=true` и по выводу найти причину красной пробы;
- [ ] посчитать дни до истечения сертификата из `probe_ssl_earliest_cert_expiry`;
- [ ] по сочетанию внешней и прямой проб определить, какой слой отказал;
- [ ] объяснить, что такое exporter, и назвать примеры;
- [ ] сравнить Zabbix и Prometheus для базовых проверок.

**Дальше:** [Урок 8.5: Алерты и Alertmanager](05-alertmanager.md)
