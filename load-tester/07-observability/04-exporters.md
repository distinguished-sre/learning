---
layout: lesson
title: "Экспортеры: хост, контейнеры и PostgreSQL"
topic: 7
lesson: "7.4"
time: "3.5 ч"
---

## Зачем это нужно

Я буду рядом, пока ты разбираешься, куда смотреть. Ты поднимаешь нагрузку на «Магазин», и p95 из [урока 7.2](02-promql.md) прыгает с 80 до 900 мс. Дашборд RED из [урока 7.3](03-grafana.md) говорит: запросы стали медленными. А почему, он не знает. Зато это видно командой `docker stats` (она показывает, сколько процессора и памяти ест каждый контейнер):

```text
$ docker stats
CONTAINER   CPU %
shop        99.8%
postgres    11.4%
redis       2.1%
payment     3.5%
```

Контейнер `shop` занял почти всё выданное ему ядро, а остальные сервисы простаивают. Хост при этом может быть свободен: тормозит не машина, а лимит процессора, выданный сервису, и новые серверы тут не помогут.

Метрики самого «Магазина» (`http_requests_total`, `http_request_duration_seconds`) описывают то, что видит клиент, а про процессор и память ничего не знают. Эти данные собирают маленькие программы, **экспортёры** (exporter). В стенде их три: `node-exporter` следит за хостом, `cadvisor` за контейнерами, `postgres-exporter` за базой. Во время теста ты кладёшь рядом «что видит клиент» и «что с ресурсами» и ищешь ресурс, упёршийся в предел.

Шаг проекта: ты пишешь скрипт `orders_load.py` с фоновой нагрузкой (он пригодится в уроках 7.5 и 7.6). По метрикам экспортёров находишь **узкое место**: в тесте входа оно окажется не на хосте, а внутри контейнера `shop`. Результат записываешь в таблицу USE `~/perf-lab/07-monitoring/use-table.md`.

## Что нужно знать

- Prometheus, цели (targets), `up`, типы метрик и метки: [урок 7.1](01-metrics-prometheus.md). Профиль мониторинга уже должен работать (`docker compose --profile monitoring up -d --wait`).
- PromQL: `rate`, `sum by`, `avg`, деление рядов: [урок 7.2](02-promql.md). Здесь запросы длиннее, но собраны из тех же деталей.
- Grafana Explore или Prometheus UI, чтобы выполнять запросы: [урок 7.3](03-grafana.md).
- Контейнер, лимит процессора и памяти, `compose.yaml`: [урок 5.1](../05-docker/01-containers.md) и [урок 5.3](../05-docker/03-compose-shop.md). В нашем стенде у `shop` и `postgres` стоит `cpus: "1.0"`, у `shop` ещё `mem_limit: 512m`, и это важно для всего урока.
- Одна мысль наперёд: очередь появляется, когда ресурс занят почти всё время. Подробно об этом будет в [уроке 8.2](../08-perf-theory/02-queues-littles-law.md).

## Картина целиком

Спидометр покажет, что машина поехала медленнее, но не скажет почему: для этого есть датчики температуры и давления масла. Метрики приложения это спидометр, они описывают результат. Экспортёры это датчики в моторном отсеке: они описывают **ресурсы**, из-за которых результат стал таким.

```mermaid
flowchart TD
    %% look app: A B S | data: D | watch: N C P PR G
    A["Ядро Linux хоста<br>/proc и /sys"] --> N["node-exporter<br>:9100"]
    B["Docker и cgroups<br>контейнеров"] --> C["cAdvisor<br>:8080"]
    D["PostgreSQL<br>pg_stat_*"] --> P["postgres-exporter<br>:9187"]
    S["shop и payment<br>/metrics"] --> PR["Prometheus<br>:9090"]
    N --> PR
    C --> PR
    P --> PR
    PR --> G["Grafana<br>:3000"]
```

У каждого источника свой «переводчик» в формат Prometheus, а тот раз в 5 секунд обходит всех. Сервисы `shop` и `payment` отдают метрики сами, им экспортёр не нужен.

## Теория

### Экспортёр: переводчик между системой и Prometheus

Prometheus умеет только ходить по адресам и читать текст в своём формате. А Linux и PostgreSQL так свои счётчики не отдают. Как же Prometheus узнает, сколько процессора занято?

Нужен переводчик: на каждый вопрос он переспрашивает собеседника и пересказывает ответ. Такая программа и называется **экспортёром**. Сам он ничего не копит: счётчики ведёт система, а экспортёр отдаёт их текущие значения.

На каждый скрейп (`GET /metrics` раз в 5 секунд, [урок 7.1](01-metrics-prometheus.md)) экспортёр читает источник. `node-exporter` читает виртуальные файлы ядра `/proc` и `/sys`, `cadvisor` такие же счётчики контейнеров, `postgres-exporter` системные представления `pg_stat_*` через `SELECT`. В `prometheus.yml` они подключены обычными целями:

```yaml
  - job_name: node
    static_configs: [{targets: ["node-exporter:9100"]}]
  - job_name: cadvisor
    static_configs: [{targets: ["cadvisor:8080"]}]
  - job_name: postgres
    static_configs: [{targets: ["postgres-exporter:9187"]}]
```

Имена в адресах это имена сервисов Compose. Порты 9100, 8080 и 9187 **не опубликованы**: в `compose.yaml` у этих сервисов нет `ports:`. Поэтому из браузера и `curl` с хоста ты к ним не попадёшь, смотри через Prometheus или изнутри сети Compose.

Осторожно: экспортёр не агент. Агент (программа-сборщик, о ней в уроке 7.5) сам отправляет данные, а экспортёр пассивен и просто отвечает на `/metrics`. Он знает про ресурсы, но не знает, какому запросу пользователя они достались. Я в начале сам путал эти два мира и искал причину тормозов не там.

> **Главное:** экспортёр это пассивный переводчик: Prometheus сам приходит за значениями, экспортёр читает систему и отвечает.
{: .key}

### node-exporter: здоров ли хост

Прежде чем жаловаться на медленную кассу, убедись, что в магазине есть свет. Хост это машина, на которой стоит стенд, и все контейнеры делят её процессор, память и диск: перегружен хост, и любой тест покажет плохие числа. Метрики `node-exporter` называются `node_*`, подключён он так:

```yaml
  node-exporter:
    image: prom/node-exporter:v1.12.1
    profiles: [monitoring]
    pid: host
    command: ["--path.rootfs=/host"]
    volumes: ["/:/host:ro,rslave"]
```

Корень хоста подключён внутрь контейнера по пути `/host` **только для чтения** (`ro`), а флаг `--path.rootfs=/host` подсказывает, где он.

Главная метрика процессора `node_cpu_seconds_total` это counter (урок 7.1): сколько секунд каждое ядро провело в каждом режиме. Метки: `cpu` (номер ядра) и `mode` (режим). Режим `idle` значит «простаивает», `user` «выполняет код программ», `system` «работает ядро», `iowait` «ждёт диск». Режим `steal` бывает в виртуалке: ядро было готово работать, но гипервизор (программа, которая делит один компьютер между несколькими виртуальными) отдал процессор другой виртуалке.

За секунду каждое ядро проживает ровно секунду. На четырёх ядрах `rate(node_cpu_seconds_total{mode="idle"}[1m])` вернул 0,80; 0,90; 0,85; 0,95: такую долю секунды каждое ядро простаивало. Среднее 0,875, то есть простой 87,5%, а занято 12,5%. Запросом это пишется так:

```promql
1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))
```

`rate` превращает счётчик в долю по каждому ядру, `avg` усредняет по ядрам, `1 -` переходит от «простаивает» к «занято». Это условие алерта `HostHighCpu` (порог 0,9; алерты в [уроке 7.6](06-alerts-incidents.md)). А на что уходит процессор, покажет разбивка по режимам:

```promql
sum by (mode) (rate(node_cpu_seconds_total{mode!="idle"}[1m]))
```

> **Прикинь сам:** запрос вернул `user 1.1`, `system 0.3`, `iowait 0.0` на хосте с четырьмя ядрами. Сколько ядер занято и какой это процент?
{: .predict}

Складываем: 1,1 + 0,3 = 1,4 ядра из четырёх, то есть 35%. Много `iowait` значит, что узкое место диск, а не процессор. Много `steal` значит, что мощность виртуалки плавает, и результаты теста тоже.

Рядом с занятостью смотри на очередь. Метрика `node_load1` это load average из [урока 1.3](../01-linux/03-processes-resources.md): среднее число задач за минуту, которые работают на ядрах или ждут ядро или диск. Само число ничего не говорит: четвёрка на четырёх ядрах значит «очереди нет», а на одном ядре «в очереди три лишних». Поэтому делят на число ядер:

```promql
node_load1 / count without (cpu, mode) (node_cpu_seconds_total{mode="idle"})
```

Рядов `idle` по одному на ядро, так что `count` даёт число ядер, а `without (cpu, mode)` оставляет те же метки, что у `node_load1`, иначе деление вышло бы пустым. Результат 0,3 комфорт, 1,0 предел, 2,0 значит, что в очереди столько же задач, сколько работает на ядрах. Это **насыщение** (saturation, [урок 7.3](03-grafana.md)): работа ждёт, потому что ресурс не успевает.

> **Проверь понимание:** `node_load1 = 6` на хосте с 4 ядрами, а CPU занят на 55%. Возможно ли такое? Что посмотреть?
>
> <details markdown="1">
> <summary>Ответ</summary>
>
> Да. Load считает и задачи, ждущие диск. Если много процессов упёрлись в медленный диск, ядра простаивают, а load высокий. Смотри `iowait` в `node_cpu_seconds_total` и `rate(node_disk_io_time_seconds_total[1m])`: скорее всего, узкое место диск.
>
> </details>

> **Главное:** загрузку процессора считают как «единица минус простой», а очередь к нему показывает load average, поделённый на число ядер.
{: .key}

### Память и диск хоста

На хосте с 16 ГБ памяти свободными числятся 300 МБ. Паника? Нет, и сейчас станет ясно почему.

Linux намеренно занимает свободную память под **кэш файлов** (page cache, [урок 1.3](../01-linux/03-processes-resources.md)): диск медленный, а память быстрая. Когда память нужна программе, ядро вытесняет кэш. Поэтому `node_memory_MemFree_bytes` почти всегда мала и ничего не говорит. Смотри на `node_memory_MemAvailable_bytes`: сколько памяти программы могут получить, если попросят. Занятость:

```promql
1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes
```

Всего 16 ГБ, доступно 11 ГБ: 1 − 11/16 = 0,31, занято 31%. Настоящая беда это своп (память выгружена на диск) и OOM-убийства.

<details markdown="1">
<summary>Для любопытных: своп, OOM, диск и сеть хоста, строка pid: host</summary>

Первый признак: **своп** (swap, файл на диске, куда ядро выгружает память), то есть `rate(node_vmstat_pswpout[1m])` больше нуля: всё замедляется в десятки раз. Второй: `increase(node_vmstat_oom_kill[1h]) > 0`, ядро убило процесс из-за нехватки памяти.

Заполненность диска: `1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"}` (условие отсекает «мнимые» файловые системы). Забитый диск ломает PostgreSQL и логи, поэтому `predict_linear(node_filesystem_avail_bytes[1h], 4 * 3600) < 0` продолжает последний час прямой и проверяет, кончится ли место через 4 часа. Занятость диска работой покажет `rate(node_disk_io_time_seconds_total[1m])`: 0,95 значит «занят 95% времени».

Метрики сети называются `node_network_*`. Входящая скорость в битах в секунду: `rate(node_network_receive_bytes_total{device="eth0"}[1m]) * 8` (каналы меряют в битах, диски в байтах). Рост `node_network_receive_errs_total` и `node_network_receive_drop_total` это тревога.

Но у сети контейнера своё пространство: эти ряды показывают интерфейсы **самого контейнера** (виртуальный `eth0`), а не карту хоста, для неё нужен `network_mode: host`. Трафик сервисов точнее покажет cAdvisor. Строка `pid: host` даёт контейнеру видеть процессы хоста, для CPU, памяти, диска и сети она не нужна.

</details>

> **Главное:** смотри на `MemAvailable`, а не на `MemFree`, и тревожься не из-за высокой занятости, а из-за свопа и OOM-убийств.
{: .key}

### cAdvisor: что творится внутри контейнеров

Хост занят на 40%, а `shop` тормозит. `node-exporter` не скажет, чей это процессор. К тому же у контейнера есть **лимит** (`cpus: "1.0"` и `mem_limit: 512m` у `shop`), и упереться в него можно при свободном хосте. **cAdvisor** (Container Advisor, «советчик по контейнерам») показывает ресурсы каждого контейнера отдельно.

Цифры он берёт из **cgroups**, контрольных групп ядра ([урок 5.4](../05-docker/04-limits-stats.md)): Docker кладёт каждый контейнер в свою группу, cAdvisor читает их из `/sys/fs/cgroup` и называет контейнеры по данным Docker. В стенде он подключён так:

```yaml
  cadvisor:
    image: ghcr.io/google/cadvisor:v0.60.6
    profiles: [monitoring]
    privileged: true
    command: ["--docker_only=true", "--housekeeping_interval=5s"]
    volumes:
      - /:/rootfs:ro
      - /var/run:/var/run:ro
      - /sys:/sys:ro
      - /var/lib/docker:/var/lib/docker:ro
      - /dev/disk:/dev/disk:ro
```

Режим `privileged: true` снимает защитные ограничения, а тома дают заглянуть в cgroups и Docker: без этого cAdvisor ничего бы не увидел. Флаг `--docker_only=true` оставляет только контейнеры Docker, `--housekeeping_interval=5s` обновляет значения каждые 5 секунд. У метрик есть метка `name`, имя контейнера (`shop-shop-1`, `shop-postgres-1`). Ещё cAdvisor копирует метки Docker с префиксом `container_label_`, например `container_label_com_docker_compose_service="shop"` (имя сервиса без `-1`): ею пользуются уроки темы 11. Если запрос вернул пусто, проверь имя: `count by (name) (container_cpu_usage_seconds_total{name!=""})`.

Counter `container_cpu_usage_seconds_total` это CPU-секунды контейнера. Берёшь `rate` и получаешь, сколько ядер он занимает сейчас:

```promql
rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m])
```

Значение 0,35 значит «35% одного ядра», 1,0 «ядро занято полностью». Лимит записан в `container_spec_cpu_quota` (сколько микросекунд CPU разрешено за период) и `container_spec_cpu_period` (длина периода, обычно 100 000 мкс, то есть 100 мс). У `shop` квота 100 000 на период 100 000: ровно **одно ядро**. Загрузка относительно лимита:

```promql
sum by (name) (rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m]))
  / sum by (name) (container_spec_cpu_quota{name="shop-shop-1"} / container_spec_cpu_period{name="shop-shop-1"})
```

`sum by (name)` нужен, потому что у счётчика CPU есть лишняя метка `cpu`: без свёртки наборы меток не совпадут, и деление вернёт пустоту.

> **Прикинь сам:** у контейнера лимит `cpus: "0.5"`, и он использует 0,35 ядра. Какова загрузка относительно лимита?
{: .predict}

Квота 50 000 на период 100 000 даёт 0,5 ядра. Делим 0,35 на 0,5 и получаем 0,7, то есть 70% лимита. 

> **Главное:** у контейнера свой лимит, и загрузку считают от него, а не от всего хоста.
{: .key}

### Троттлинг: когда контейнеру жмёт лимит

Загрузка контейнера 60%, а p95 растёт. Всё дело в том, как ядро выдаёт процессорное время.

Ядро делит время на периоды по 100 мс и в каждом выдаёт «бюджет»: 100 мс при лимите в одно ядро, 50 мс при 0,5 ядра. Когда бюджет потрачен, процессы контейнера **замораживаются** до следующего периода, это **троттлинг** (throttling, урок 5.4). Замороженный запрос заканчивается позже, и p95 растёт при нормальной средней загрузке.

Его видно по счётчикам `container_cpu_cfs_periods_total` (сколько периодов прошло) и `container_cpu_cfs_throttled_periods_total` (в скольких контейнер заморозили). Доля замороженных:

```promql
rate(container_cpu_cfs_throttled_periods_total{name="shop-shop-1"}[1m])
  / rate(container_cpu_cfs_periods_total{name="shop-shop-1"}[1m])
```

За минуту проходит 600 периодов по 100 мс, то есть `rate(periods)` равен 10 в секунду. Контейнер заморожен в 384 из них, `rate(throttled_periods)` равен 6,4. Доля 6,4 / 10 = 0,64: в **64% периодов** контейнер работал урывками, и запрос в такой период ждёт лишнее, до следующего периода. Стабильно больше 5-10% это повод для внимания. Вот тест входа пользователей: пароль проверяется алгоритмом bcrypt, он намеренно медленный и грузит процессор единственного воркера `shop`. Мы повторим его в практике.

<div class="viz" data-viz="chart" data-level="danger" data-type="line" data-x="0:00,0:30,1:00,1:30,2:00,2:30,3:00" data-series='[{"name":"CPU хоста, %","values":[6,9,34,38,37,36,8],"unit":"%"},{"name":"CPU shop от лимита, %","values":[4,6,97,99,99,98,5],"unit":"%"},{"name":"Троттлинг shop, %","values":[0,0,58,64,66,62,0],"unit":"%"}]' data-x-label="Время теста, мин:сек" data-y-label="Процент" data-unit="%" data-explain="Хост свободен, а контейнер упёрся в лимит. Тест входа пользователей начался на 0:40. Хост загружен на 36-38%, и по нему можно подумать, что запас большой. Но контейнер shop упёрся в лимит в одно ядро: загрузка 97-99% от лимита и 58-66% периодов с принудительной паузой. Узкое место внутри контейнера, а не на хосте."></div>

> **Главное:** процессор контейнера не отключают, а притормаживают, и видно это по доле замороженных периодов, а не по загрузке хоста.
{: .key}

### Память контейнера и OOM

Когда не хватает процессора, программа замедляется. Когда не хватает памяти, её убивают.

У cAdvisor три близкие метрики памяти (в байтах). `container_memory_usage_bytes` включает весь **кэш файлов**, который можно выбросить. `container_memory_working_set_bytes` (working set, «рабочий набор») это та же память без кэша файлов, которым давно не пользовались. `container_memory_rss` это память самих процессов (RSS из урока 1.3). Для решений бери `working_set`: он ближе всех к тому, что контейнеру действительно нужно. Но это оценка: часть недавнего кэша ядро при нехватке ещё может освободить. Сравнивают его с лимитом `container_spec_memory_limit_bytes` (у `shop` 536 870 912 байт, то есть 512 МБ):

```promql
container_memory_working_set_bytes{name="shop-shop-1"} / container_spec_memory_limit_bytes{name="shop-shop-1"}
```

Когда память упирается в лимит, ядро сначала выбрасывает кэш файлов. Если этого мало, оно убивает процесс контейнера (**OOM-kill**, урок 5.4), и клиенты получают обрыв соединений. При `restart: unless-stopped` Docker запускает контейнер снова, а счётчики приложения обнуляются. Следы видны по `increase(container_oom_events_total{name="shop-shop-1"}[10m])` и `changes(container_start_time_seconds{name="shop-shop-1"}[10m]) > 0` (менялось ли время старта). Осторожно: автоперезапуск прячет проблему, память снова начнёт расти, поэтому на боевых системах вешают алерт на рестарты и OOM.

Посмотрим на утечке. Переменная `LEAK_ENABLED=1` заставляет «Магазин» навсегда сохранять 10 КБ на каждый запрос (подробнее в [теме 11](../11-bottlenecks/index.md)). При 100 запросах в секунду это около 1 МБ в секунду. Базовый уровень около 120 МБ, до лимита 512 МБ остаётся примерно 390 МБ, то есть **около 6,5 минут** до убийства. По наклону линии рабочего набора заранее видно, когда контейнер упадёт.

> **Прикинь сам:** утечка 10 КБ на запрос, 50 запросов в секунду, рабочий набор 200 МБ, лимит 512 МБ. Через сколько минут контейнер упадёт?
{: .predict}

Утекает 50 × 10 КБ = 500 КБ, около 0,5 МБ в секунду. Запас 512 − 200 = 312 МБ, 312 / 0,5 = 624 секунды, около 10 минут. Смотреть нужно не «сколько сейчас», а «куда идёт».

> **Главное:** память контейнера оценивай по `working_set` относительно лимита и по скорости роста, а не по текущему значению.
{: .key}

### postgres-exporter: что делает база

Типичный случай: команда полдня ищет ошибку в коде, а виноват один запрос без индекса. PostgreSQL сам ведёт статистику о себе в системных представлениях (views, виртуальные таблицы) `pg_stat_*`, а `postgres-exporter` превращает их в метрики. Подключён он так:

```yaml
  postgres-exporter:
    image: prometheuscommunity/postgres-exporter:v0.20.1
    profiles: [monitoring]
    environment:
      DATA_SOURCE_NAME: postgresql://shop:shop@postgres:5432/shop?sslmode=disable
```

`DATA_SOURCE_NAME` это строка подключения: пользователь и пароль `shop`, адрес `postgres:5432`, база `shop`. `sslmode=disable` отключает шифрование канала (SSL), внутри учебной сети оно не нужно. На работе заводят отдельного пользователя с ролью `pg_monitor`, у которой права только читать статистику. Экспортёр открывает **своё** соединение и занимает один слот из `max_connections=100` (значение из `compose.yaml`). Набор метрик зависит от версии, поэтому сначала спроси Prometheus: `count by (__name__) ({job="postgres"})`.

Первая группа: соединения. `pg_stat_database_numbackends{datname="shop"}` показывает, сколько соединений открыто к базе `shop`. У «Магазина» один воркер (`WEB_CONCURRENCY=1`) и пул соединений (`DB_POOL_MIN=1`, `DB_POOL_MAX=5`, [урок 2.3](../02-web/03-backend-anatomy.md)), плюс соединение экспортёра. Значит, в покое обычно 2, под нагрузкой не больше 6. Если число стоит на 6, пул «Магазина» исчерпан: на этот случай есть алерт `ShopDbPoolExhausted` по `shop_db_pool_waiting`. До `max_connections=100` далеко, поэтому в свой пул «Магазин» упрётся намного раньше, чем в базу.

Вторая: кэш. Доля чтений, обслуженных из памяти, а не с диска (hit ratio, «доля попаданий»):

```promql
sum(rate(pg_stat_database_blks_hit{datname="shop"}[5m]))
  / (sum(rate(pg_stat_database_blks_hit{datname="shop"}[5m])) + sum(rate(pg_stat_database_blks_read{datname="shop"}[5m])))
```

Значение 0,99 хорошее, ниже 0,9 значит частые чтения с диска.

Третья: полный перебор таблицы. В «Магазине» нет индекса на `orders.user_id`, и запрос `SELECT ... FROM orders WHERE user_id = ...` читает все 200 000 строк (Seq Scan, [урок 2.4](../02-web/04-sql-basics.md)). Каждый такой запрос увеличивает `pg_stat_user_tables_seq_scan{relname="orders"}` на 1-2 (большую таблицу PostgreSQL читает сразу несколькими процессами, и каждый засчитывается отдельным сканом), а `seq_tup_read` в сумме примерно на 200 000:

```promql
rate(pg_stat_user_tables_seq_scan{relname="orders"}[1m])
```

Результат 3,5 значит около 3,5 запусков полного перебора в секунду (примерно два запроса в секунду). После создания индекса (тема 11) `seq_scan` перестанет расти, а `idx_scan` начнёт.

Осталось найти, какой запрос виноват. В `compose.yaml` PostgreSQL запускается с `shared_preload_libraries=pg_stat_statements`: это расширение записывает, **какие запросы** выполнялись, сколько раз и сколько времени заняли. Смотрят его прямо в базе:

```bash
cd ~/learning/load-tester/project/shop
docker compose --profile monitoring exec postgres psql -U shop -d shop -c \
  "select calls, round(mean_exec_time::numeric, 1) as mean_ms, round(total_exec_time::numeric) as total_ms, left(query, 60) as query from pg_stat_statements order by total_exec_time desc limit 5;"
```

Команда берёт пять самых затратных запросов по суммарному времени. `calls` это число вызовов, `mean_ms` среднее время одного, `total_ms` суммарное. Если один мелкий запрос вызван тысячи раз, это признак **N+1**: на один запрос API код спрашивает базу в цикле, по одной строке за раз, и на 100 заказов уходит 101 запрос вместо двух. Каждый такой запрос быстрый, но `calls` огромен, и база с пулом заняты зря. Статистика копится с создания базы вместе с загрузкой данных, поэтому перед замером её сбрасывают функцией `pg_stat_statements_reset()`.

> **Проверь понимание:** в `numbackends` стабильно 6, на графике ровная полка, а p95 «Магазина» растёт. Что это значит и что проверить дальше?
>
> <details markdown="1">
> <summary>Ответ</summary>
>
> Шесть это максимум: пул «Магазина» исчерпан, запросы ждут свободного соединения. Проверь `shop_db_pool_waiting` и `shop_db_connection_wait_seconds`. Узкое место это пул, а не сама база: PostgreSQL при этом может быть почти свободна.
>
> </details>

<details markdown="1">
<summary>Для любопытных: справочник метрик PostgreSQL для нагрузочника</summary>

| Метрика | Что значит |
|---|---|
| `pg_up` | 1, если экспортёр подключился к базе |
| `pg_stat_database_xact_commit`, `..._xact_rollback` | завершённые транзакции: скорость (TPS) и доля откатов |
| `pg_stat_database_tup_returned`, `..._tup_fetched` | сколько строк прочитано и отдано |
| `pg_stat_database_deadlocks` | взаимные блокировки: редкая, но серьёзная проблема |
| `pg_stat_user_tables_idx_scan{relname}` | сколько раз использовали индекс: сравни с `seq_scan` |
| `pg_locks_count{mode}` | сколько блокировок каждого режима |
| `pg_database_size_bytes{datname}` | размер базы: рост за тест |

</details>

> **Главное:** по `pg_stat_*` видно три вещи: сколько соединений занято, читает ли база из памяти и не перебирает ли она таблицы целиком.
{: .key}

### Метод USE: список вопросов к каждому ресурсу

Тест идёт, дашборд красный, метрик десятки. Метод **USE** ([урок 1.3](../01-linux/03-processes-resources.md), [урок 7.3](03-grafana.md)) задаёт каждому ресурсу (процессору, памяти, диску, сети, пулу соединений) три вопроса. **Utilization** (загрузка): какую долю времени ресурс занят. **Saturation** (насыщение): сколько работы ждёт в очереди. **Errors** (ошибки): сколько отказов он уже выдал.

Метод превращается в таблицу. Вот она для нашего стенда:

| Ресурс | Загрузка (U) | Насыщение (S) | Ошибки (E) |
|---|---|---|---|
| CPU хоста | `1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))` | `node_load1 / число ядер` | нет отдельной |
| CPU контейнера | `rate(container_cpu_usage_seconds_total{name=...}[1m]) / лимит` | доля троттлинга `throttled_periods / periods` | нет отдельной |
| Память контейнера | `working_set / spec_memory_limit` | нет отдельной (смотри рост) | `container_oom_events_total` |
| Диск хоста | `rate(node_disk_io_time_seconds_total[1m])` | `rate(node_disk_io_time_weighted_seconds_total[1m])` | нет отдельной |
| Пул соединений БД | `1 - shop_db_pool_available / shop_db_pool_size` | `shop_db_pool_waiting` | `http_requests_total{status="503"}` |
| Соединения PostgreSQL | `numbackends / max_connections` | нет отдельной | `pg_stat_database_deadlocks` |

У пула соединений тоже есть ёмкость (до 5 соединений, доля считается от открытых), очередь (`waiting`) и отказы (503 по таймауту). Сначала RED из урока 7.3 подтверждает, что клиенту плохо, потом USE обходит ресурсы.

```mermaid
flowchart TD
    %% look ok: D
    A{"RED: пользователям плохо?"} -->|да| B["Берём ресурс<br>по списку USE"]
    B --> C{"Есть очередь или ошибки?"}
    C -->|да| D["Нашли узкое место"]
    C -->|нет| E["Следующий ресурс"]
    E --> B
```

Переключай сценарии на доске и следи за подсвеченным ресурсом.

<div class="viz" data-viz="obs-use-board" data-scenario="bcrypt"></div>

В каждой поломке виноват **другой** ресурс. Только при утечке памяти загрузка 94% опасна сама по себе, в остальных сценариях тревожит очередь (троттлинг, ожидание соединения).

Разберём сценарий bcrypt, как твой тест входа. Хост: загрузка 37%, load на ядро 0,3, красных сигналов нет. Контейнер `shop`: 99% **от лимита в одно ядро**, троттлинг 64% периодов. Контейнер `postgres`: 8%. Пул: 20%, очереди нет. Вывод: приложение упёрлось в процессор **контейнера**. Что с этим делать, решит тема 11: добавить воркеров (`WEB_CONCURRENCY`), поднять лимит `cpus` или снизить `BCRYPT_ROUNDS`.

Осторожно: «загрузка 100%» не всегда беда, пока очереди нет, ресурс просто хорошо использован. И наоборот, при низкой загрузке очередь бывает: её создают лимиты и пулы.

> **Проверь понимание:** `shop_db_pool_waiting = 4`, CPU `shop` 15%, CPU `postgres` 10%, хост свободен. Какой ресурс насыщен и что подозревать?
>
> <details markdown="1">
> <summary>Ответ</summary>
>
> Насыщен пул соединений: очередь 4 при свободных процессорах. Подозревай то, что держит соединение долго: оплату внутри транзакции заказа или долгие запросы. Следующий шаг: `shop_payment_duration_seconds` и `pg_stat_statements`.
>
> </details>

> **Главное:** для каждого ресурса спрашивай про загрузку, очередь и ошибки, и ищи не самое высокое число, а то место, где появилась очередь.
{: .key}

## Практика

Все файлы урока складывай в `~/perf-lab/07-monitoring/`. Нагрузку даём только на свой стенд.

### 1. Убедись, что экспортёры живы

Стенд с мониторингом должен работать:

```bash
cd ~/learning/load-tester/project/shop
docker compose --profile monitoring ps --status running --services | sort | tr '\n' ' '; echo
```

Разбор: `ps --status running --services` печатает только имена запущенных сервисов, `sort` сортирует, `tr '\n' ' '` склеивает в строку.

```text
alertmanager alloy cadvisor grafana loki node-exporter payment postgres postgres-exporter prometheus redis shop tempo 
```

Если чего-то нет, подними всё заново: `docker compose --profile monitoring up -d --wait`. Теперь в Prometheus (`http://localhost:9090`) выполни:

```promql
up{job=~"node|cadvisor|postgres"}
```

```text
up{instance="node-exporter:9100", job="node"}              1
up{instance="cadvisor:8080", job="cadvisor"}               1
up{instance="postgres-exporter:9187", job="postgres"}      1
```

**Как читать вывод:** три ряда, все со значением 1, значит, три экспортёра отвечают. Если у какого-то `0`, открой `http://localhost:9090/targets`: там причина (`connection refused`, `context deadline exceeded`).

Теперь посмотри на «сырой» ответ экспортёра. Порты не опубликованы, поэтому заходим в сеть Compose изнутри контейнера Prometheus (в нём есть `wget`):

```bash
docker compose --profile monitoring exec prometheus \
  wget -qO- http://node-exporter:9100/metrics | grep -E '^node_(load1|memory_MemTotal_bytes|memory_MemAvailable_bytes) '
```

Разбор: `exec prometheus` выполняет команду внутри контейнера Prometheus; `wget -qO-` скачивает страницу и печатает её в стандартный вывод (`-q` тихо, `-O-` в консоль); `grep -E '^node_(...) '` оставляет три нужные строки (`^` начало строки, пробел в конце не даёт поймать `node_load15`).

```text
node_load1 0.42
node_memory_MemAvailable_bytes 1.1823e+10
node_memory_MemTotal_bytes 1.6636e+10
```

**Как читать вывод:** запись `1.1823e+10` это 1,1823 × 10¹⁰ байт ≈ 11 ГБ. Видно: формат точно такой же, как у `/metrics` магазина из урока 7.1: имя, пробел, число.

**Типичные ошибки:**

- `wget: bad address 'node-exporter'`: контейнер `node-exporter` не запущен или ты не в каталоге `~/learning/load-tester/project/shop`.
- Пустой вывод после `grep`: опечатка в имени метрики. Убери `| grep ...` и смотри `| head -30`.

### 2. Напиши генератор фоновой нагрузки

Нужна нагрузка, при которой метрики шевелятся. Сохрани готовый скрипт ниже (виртуальное окружение из [урока 4.5](../04-python/05-venv-requests.md)). В этом уроке он работает как инструмент: разберись с режимом, числом пользователей, длительностью и паузой в команде запуска. Устройство потоков `threading` пока можно не разбирать: твоя задача дальше связать нагрузку с метриками хоста, контейнеров и базы.

```bash
source ~/perf-lab/.venv/bin/activate
cat > ~/perf-lab/07-monitoring/orders_load.py <<'EOF'
"""Фоновая нагрузка на «Магазин» для уроков 7.4-7.6.

Запуск: python orders_load.py <режим> <пользователей> <секунд> [пауза]
Режимы: orders (покупки: каталог, корзина, заказ) и login (только вход).
"""
import random
import sys
import threading
import time

import requests

BASE = "http://localhost:8000"
mode = sys.argv[1] if len(sys.argv) > 1 else "orders"
users = int(sys.argv[2]) if len(sys.argv) > 2 else 6
seconds = int(sys.argv[3]) if len(sys.argv) > 3 else 120
pause = float(sys.argv[4]) if len(sys.argv) > 4 else 1.0
stop_at = time.time() + seconds
stats = {"ok": 0, "fail": 0}
lock = threading.Lock()


def count(ok):
    with lock:
        stats["ok" if ok else "fail"] += 1


def login(session, number):
    body = {"email": f"user{number:04d}@shop.lab", "password": "password"}
    reply = session.post(f"{BASE}/api/login", json=body, timeout=30)
    if reply.status_code != 200:
        return False
    session.headers["Authorization"] = "Bearer " + reply.json()["token"]
    return True


def worker(number):
    session = requests.Session()
    try:
        while time.time() < stop_at:
            if mode == "login":
                count(login(session, number))
                continue
            if "Authorization" not in session.headers and not login(session, number):
                count(False)
                time.sleep(1)
                continue
            product = random.randint(1, 10000)
            session.get(f"{BASE}/api/products", timeout=30)
            session.get(f"{BASE}/api/products/{product}", timeout=30)
            session.post(f"{BASE}/api/cart/items", json={"product_id": product, "qty": 1}, timeout=30)
            reply = session.post(f"{BASE}/api/orders", timeout=60)
            count(reply.status_code == 201)
            if reply.status_code != 201:
                # Неудачный заказ оставляет товар в корзине: уберём, чтобы корзина не росла.
                session.delete(f"{BASE}/api/cart/items/{product}", timeout=30)
            time.sleep(pause)
    except requests.RequestException as error:
        print(f"пользователь {number}: {error}")


threads = [threading.Thread(target=worker, args=(n,)) for n in range(1, users + 1)]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
print(f"режим {mode}, {users} пользователей, {seconds} с: успешно {stats['ok']}, с ошибкой {stats['fail']}")
EOF
python -c "import ast,sys; ast.parse(open('$HOME/perf-lab/07-monitoring/orders_load.py').read()); print('синтаксис в порядке')"
```

Разбор скрипта по частям:

- `sys.argv` это аргументы командной строки: режим, число «пользователей», сколько секунд работать, пауза между покупками. Значения по умолчанию записаны после `else`.
- `threading.Thread` запускает каждого пользователя в отдельном потоке: они работают одновременно, как настоящие покупатели. С одним потоком упрёшься в сам генератор, а не в «Магазин» (подробно в теме 9). Ещё одно предупреждение: генератор на том же хосте искажает графики CPU хоста. На работе его запускают на отдельной машине, а в лабе смотри CPU по контейнерам (`container_cpu_usage_seconds_total`), а не по хосту.
- `login` отправляет `POST /api/login`, забирает `token` из ответа и кладёт его в заголовок `Authorization: Bearer ...` (формат из темы 2).
- Режим `login` повторяет только вход. В «Магазине» пароль проверяется алгоритмом bcrypt (`BCRYPT_ROUNDS=12`): он намеренно медленный и нагружает процессор, ровно то, что нужно для теста узкого места.
- Режим `orders` для каждой итерации: открыть каталог, открыть карточку случайного товара, положить его в корзину, оформить заказ. Заказ вызывает оплату (`payment`), она нам пригодится в уроке 7.6.
- `count(...)` складывает успехи и неудачи под блокировкой `lock`, чтобы потоки не затирали друг друга. В конце печатается итог.

```text
синтаксис в порядке
```

**Типичные ошибки:**

- `ModuleNotFoundError: No module named 'requests'`: не активировано окружение. Выполни `source ~/perf-lab/.venv/bin/activate`.
- `Connection refused`: стенд не запущен (`curl -s localhost:8000/readyz`).

### 3. Хост под нагрузкой

Открой Prometheus (`http://localhost:9090/query`) или Grafana Explore (`http://localhost:3000/explore`, источник Prometheus) и добавь вторую вкладку с запросом из этого пункта. Во втором терминале запусти тест входа на две минуты:

```bash
source ~/perf-lab/.venv/bin/activate
python ~/perf-lab/07-monitoring/orders_load.py login 8 120
```

Пока он идёт, в Prometheus выполни по очереди:

```promql
1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))
```

```promql
sum by (mode) (rate(node_cpu_seconds_total{mode!="idle"}[1m]))
```

```promql
1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes
```

Ожидаемый вид (числа зависят от твоей машины):

```text
{}                0.37
{mode="user"}     1.28
{mode="system"}   0.19
{mode="iowait"}   0.01
{}                0.31
```

**Как читать вывод:** первая строка это общая загрузка процессора хоста: 37%. На хосте на 4 ядра `user` равно 1,28 ядра: это в основном bcrypt в `shop` (до одного ядра по лимиту) и сам скрипт нагрузки. `iowait` около нуля: диск не мешает. Память почти не изменилась: тест входа её не ест. Запиши числа в блокнот: у тебя «хост здоров, ресурс не упёрся».

### 4. Контейнеры под той же нагрузкой

Пока (или сразу после) тест идёт, выполни:

```promql
rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m])
```

```promql
rate(container_cpu_cfs_throttled_periods_total{name="shop-shop-1"}[1m])
  / rate(container_cpu_cfs_periods_total{name="shop-shop-1"}[1m])
```

```promql
container_memory_working_set_bytes{name=~"shop-(shop|postgres|redis|payment)-1"} / 1024 / 1024
```

```text
{name="shop-shop-1"}   0.98
{name="shop-shop-1"}   0.61
{name="shop-shop-1"}   143.2
{name="shop-postgres-1"}  96.5
{name="shop-redis-1"}   6.4
{name="shop-payment-1"} 48.8
```

**Как читать вывод:** первая строка 0,98: `shop` использует почти одно целое ядро, то есть **весь свой лимит**. Вторая строка 0,61: в 61% периодов контейнер заморожен. Третий запрос показывает память в мегабайтах по четырём контейнерам «Магазина», без мониторинга. Для `shop` лимит 512 МБ, и 143 МБ это комфортные 28%. Теперь сравни с хостом из пункта 3: **хост на 37%, контейнер на 98%**. Вот что называется узкое место: тормозит не машина, а ограничение контейнера.

Сохрани для себя три-четыре числа, они пригодятся в итоге.

**Типичные ошибки:**

- Пустой ответ: название контейнера у тебя другое. Выполни `count by (name) (container_cpu_usage_seconds_total{name!=""})` и возьми имя оттуда.
- Троттлинг 0 при загрузке 0,98: подожди 1-2 минуты, `rate[1m]` усредняет за минуту. Если не растёт, проверь, что ты не изменял `cpus:` в `compose.yaml`.

> Не знаешь, что значит метрика экспортёра? Скопируй её имя вместе с запросом и спроси нейросеть, что она измеряет и в каких единицах. Проверь по `# HELP` в выводе экспортёра: имя нейросеть может запомнить из старой версии.
{: .ai}

### 5. PostgreSQL: соединения и полный перебор таблицы

Сначала найди, какие метрики есть:

```promql
count by (__name__) ({job="postgres", __name__=~"pg_stat_database_.*|pg_stat_user_tables_.*"})
```

Вернётся список имён: `pg_stat_database_numbackends`, `pg_stat_user_tables_seq_scan` и другие. Если какого-то из имён нет в твоей версии экспортёра, используй близкое по смыслу из этого списка.

Сначала сбрось статистику запросов:

```bash
cd ~/learning/load-tester/project/shop
docker compose --profile monitoring exec postgres psql -U shop -d shop -c "select pg_stat_statements_reset();"
```

`pg_stat_statements` копит статистику с первого запуска базы, включая загрузку данных, а она самая дорогая в таблице: без сброса в топе окажутся `INSERT` и `UPDATE` сида, а не запросы магазина. Команда вернёт время сброса.

Теперь вызови «дорогой» запрос заказов 200 раз. Для этого получи токен и сделай серию запросов:

```bash
TOKEN=$(curl -s -X POST localhost:8000/api/login -H 'Content-Type: application/json' \
  -d '{"email":"user0001@shop.lab","password":"password"}' | jq -r .token)
for i in $(seq 1 200); do
  curl -s -o /dev/null -H "Authorization: Bearer $TOKEN" localhost:8000/api/orders
done
echo готово
```

Разбор: `$(...)` подставляет результат команды в переменную `TOKEN`; `jq -r .token` вынимает поле `token` из JSON-ответа; `for i in $(seq 1 200)` повторяет `GET /api/orders` двести раз; `-o /dev/null` выбрасывает тело ответа, нам нужен только эффект на базу.

Через минуту в Prometheus:

```promql
increase(pg_stat_user_tables_seq_scan{relname="orders"}[5m])
```

```promql
pg_stat_database_numbackends{datname="shop"}
```

```text
{relname="orders"}   380
{datname="shop"}     2
```

Число `seq_scan` приблизительное, у тебя оно будет другим.

**Как читать вывод:** при каждом из 200 запросов PostgreSQL прочитал таблицу `orders` целиком (200 запросов дали около 300-400 новых `seq_scan`: на каждый запрос приходится один-два скана, потому что таблицу читают сразу ведущий процесс и помощник; точное число зависит от машины). Важно, что счётчик растёт вместе с запросами, а `idx_scan` по `orders` не растёт. Это и есть «нет индекса на `orders.user_id`»: чем больше таких запросов, тем сильнее нагружен процессор базы. Соединений в покое два: одно у пула «Магазина» и одно у экспортёра (запущенный `psql` добавил бы ещё одно). Сразу после нагрузки увидишь до шести: пул отпускает лишние соединения не сразу.

Заодно посмотри топ запросов (команда из теории):

```bash
docker compose --profile monitoring exec postgres psql -U shop -d shop -c \
  "select calls, round(mean_exec_time::numeric, 1) as mean_ms, left(query, 50) as query from pg_stat_statements order by total_exec_time desc limit 2;"
```

```text
 calls | mean_ms |                       query
-------+---------+----------------------------------------------------
   200 |    38.4 | SELECT id, status, total, created_at FROM orders W
  4000 |     0.6 | SELECT oi.order_id, oi.product_id, p.name, oi.qty,
```

Числа у тебя будут другими.

**Как читать вывод:** запрос по `orders` вызван 200 раз и в среднем занимает 38 мс, запрос позиций заказа 0,6 мс, то есть один запрос по `orders` примерно в шестьдесят раз дороже. Но позиций вызвано 4000 раз, в двадцать раз больше: заказы возвращают по 20 строк, и на каждую делается отдельный запрос позиций, это и есть «N+1»: один запрос за списком и ещё по одному на каждый его элемент. О нём подробно в теме 11 (термин объяснён в теории выше). По `total_exec_time`: 7,7 с против 2,4 с.

**Типичные ошибки:**

- Все запросы отвечают `401`, а в `echo "$TOKEN"` пусто или `null`: токен не получен. Проверь, что вход возвращает токен: `curl -s -X POST localhost:8000/api/login -H 'Content-Type: application/json' -d '{"email":"user0001@shop.lab","password":"password"}'`.
- `relation "pg_stat_statements" does not exist`: расширение создаётся при первой инициализации базы; если том создан до включения, выполни `docker compose --profile monitoring down -v` и подними заново (данные пропадут, они восстановятся из сида).

### 6. Таблица USE для стенда

Заполни файл `~/perf-lab/07-monitoring/use-table.md`. Первые строки даны, остальные допиши сам по таблице из теории:

```markdown
# Таблица USE: стенд «Магазин»

| Ресурс | Загрузка (запрос) | Насыщение (запрос) | Ошибки | Значение в покое | Значение в тесте входа |
|---|---|---|---|---|---|
| CPU хоста | `1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))` | `node_load1 / число ядер` | нет | 0.06 | 0.37 |
| CPU контейнера shop | `rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m])` | доля троттлинга | нет | 0.04 | 0.98 / 61% |
| Память shop | | | | | |
| CPU postgres | | | | | |
| Пул соединений | | | | | |

## Вывод по тесту входа

- Что упёрлось: ____
- Чем доказано (две метрики): ____
- Что проверил и исключил (три ресурса): ____
```

Если репозиторий `~/perf-lab` настроен (тема 3), зафиксируй:

```bash
cd ~/perf-lab && git add 07-monitoring && git commit -m "7.4: таблица USE и генератор нагрузки" && git push
```

## Сломай и почини

**Поломка: слепой мониторинг.** Остановим экспортёр контейнеров и посмотрим, что сделает с графиками его отсутствие.

```bash
cd ~/learning/load-tester/project/shop
docker compose --profile monitoring stop cadvisor
```

Подожди минуту с лишним (пока старые точки не выйдут из окна `[1m]`) и выполни `up{job="cadvisor"}`, а потом `rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m])`.

**Задача:** без подсказок выясни, что ты видишь, чем «пустой график» отличается от «график с нулём» и заметил бы это алерт стенда. Просмотри `monitoring/prometheus/rules/alerts.yml`: есть ли там правило на `up{job="cadvisor"}` и что с ним стало через минуту?

<div class="viz" data-viz="flow" data-steps='[{"title":"Увидь, что график пуст","text":"Пустой график это «данных нет», а не «ноль». Он выглядит как провал в линии или как отсутствие линии."},{"title":"Проверь `up` для цели","text":"`up{job=\"cadvisor\"}` показывает 0: Prometheus не может скрейпить."},{"title":"Открой страницу targets","text":"`http://localhost:9090/targets`: напротив `cadvisor` текст ошибки, например `no such host`: имя остановленного контейнера перестаёт разрешаться."},{"title":"Проверь контейнер","text":"`docker compose --profile monitoring ps -a cadvisor`: статус `Exited`?"},{"title":"Подними и проверь","text":"`docker compose --profile monitoring start cadvisor`, через 10 секунд `up` снова 1."}]'></div>

<details markdown="1">
<summary>Что должно получиться</summary>

`up{job="cadvisor"}` равен 0, а запрос по CPU контейнера возвращает пустой результат: рядов просто нет, потому что экспортёр не отвечает. Пять основных правил `alerts.yml` (`shop`, ошибки, p95, пул и CPU хоста) этого не видят, но в группе `shop-meta` есть `ExporterDown` на `up == 0` для экспортёров: через минуту он перейдёт в `firing` (страница `http://localhost:9090/alerts`). Без него слепая зона никого не разбудила бы. Починка: `docker compose --profile monitoring start cadvisor`. Выводы запиши в `use-table.md`: «каждый экспортёр нужно сторожить алертом `up == 0`». Как устроен этот алерт и как его проверить, смотри в [уроке 7.6](06-alerts-incidents.md).

</details>

## ИИ в помощь

Нейросеть быстро объясняет, что измеряют метрики `node_*`, `container_*` и `pg_*`, но имена метрик у экспортёров менялись между версиями, и она часто называет старые. Общие правила: [ИИ-помощник](../ai.md).

**Задача:** выбрать метрики для таблицы USE (utilization, saturation, errors).

```text
Мне нужна таблица USE для хоста и контейнеров стенда: node-exporter и cAdvisor, Prometheus 3.
Для CPU, памяти, диска и сети предложи запрос PromQL на использование, насыщение и ошибки.
Для каждой метрики одной фразой объясни, что она измеряет. Если не уверен в имени метрики,
скажи об этом, а не выдумывай.
```
{: .wrap}

**Проверь ответ:** каждое имя проверь в Prometheus (`localhost:9090`, поле запроса с автодополнением) или в выводе `/metrics` экспортёра. Типичные ошибки: имя без префикса `node_` или со старым суффиксом (`node_memory_MemAvailable` вместо `node_memory_MemAvailable_bytes`), метрики PSI, которых в твоей версии может не быть.

**Задача:** понять симптом на хосте.

```text
Под нагрузкой load average вырос до <число> при <число> ядрах, занятость CPU по запросу
1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m])) составляет <число>%.
Как понять, это нехватка процессора или ожидание диска? Какие запросы выполнить следующими?
```
{: .wrap}

**Проверь ответ:** выполни предложенные запросы, например по `mode="iowait"`, и сверь с рассуждением из урока.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Экспортёр (exporter) | Программа-переводчик: читает состояние чужой системы и отдаёт его на `/metrics` в формате Prometheus |
| node-exporter | Экспортёр хоста: CPU, память, диск и сеть машины |
| cAdvisor | Экспортёр контейнеров: ресурсы каждого контейнера по отдельности |
| postgres-exporter | Экспортёр PostgreSQL: соединения, транзакции, обращения к таблицам |
| cgroup (контрольная группа) | Механизм ядра Linux: группа процессов со своими счётчиками и лимитами; на нём стоят контейнеры |
| Лимит CPU контейнера | Сколько ядер контейнеру разрешено использовать: `cpus: "1.0"` значит одно ядро |
| Троттлинг (throttling) | Принудительная пауза контейнера до конца 100-миллисекундного периода, когда лимит CPU исчерпан |
| Working set | «Рабочий набор» памяти контейнера: память процессов и недавний кэш файлов; лучшая оценка близости к лимиту, но приблизительная |
| OOM-kill | Убийство процесса ядром, когда память кончилась (out of memory) |
| Page cache | Кэш файлов в оперативной памяти; поэтому «свободно» мало, а «доступно» много |
| Load average | Среднее число задач, которым нужен процессор или диск; делят на число ядер |
| iowait | Доля времени, когда ядро простаивает в ожидании диска |
| steal | Доля времени, когда виртуалка готова работать, но гипервизор отдал процессор другой виртуалке |
| `pg_stat_*` | Системные представления PostgreSQL, где база хранит статистику о себе |
| Seq Scan | Полный перебор таблицы без индекса: база читает все строки |
| `pg_stat_statements` | Расширение PostgreSQL: статистика по каждому запросу (сколько раз, сколько времени) |
| Метод USE | Список вопросов к каждому ресурсу: загрузка (utilization), насыщение (saturation), ошибки (errors) |
| Насыщение (saturation) | Сколько работы ждёт в очереди, потому что ресурс не успевает |
| Hit ratio кэша | Доля чтений, нашедшихся в памяти; ниже 0,9 значит частые обращения к диску |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ.

{% include interview.html %}

## Проверено на версиях

Ubuntu 24.04, Docker Engine с Compose v2, стенд «Магазин» из `project/shop`, node-exporter 1.12.1, cAdvisor 0.60.6, postgres-exporter 0.20.1, PostgreSQL 18.6, Prometheus 3.15. Названия метрик экспортёров могут немного отличаться между версиями: если запрос вернул пусто, найди имя через `count by (__name__) ({job="..."})`. Октябрь 2026.

## Итог урока: ты умеешь

- [ ] Объяснить, зачем нужен экспортёр, и найти три экспортёра стенда в `prometheus.yml` и `compose.yaml`.
- [ ] Посчитать загрузку CPU и памяти хоста по `node_*` и объяснить, почему смотрим `MemAvailable`, а не `MemFree`.
- [ ] Прочитать метрики контейнера: CPU относительно лимита, троттлинг, working set и риск OOM.
- [ ] Увидеть в метриках PostgreSQL соединения и полные переборы таблиц, а топ запросов получить из `pg_stat_statements`.
- [ ] Применить метод USE: для каждого ресурса назвать загрузку, насыщение и ошибки с конкретным запросом.
- [ ] Показать, что узкое место теста входа внутри контейнера `shop`, а не на хосте, двумя метриками.
- [ ] Объяснить, чем «нет данных» отличается от «ноль», и почему экспортёры нужно сторожить.
- [ ] Вести таблицу USE в `~/perf-lab/07-monitoring/use-table.md` и запускать `orders_load.py`.

Дальше: [урок 7.5. Логи: уровни, структура, Loki и Alloy](05-logs-loki.md): метрики показали, что и где сломалось, а логи расскажут, что происходило с конкретным запросом.

**Глубже:** разбор экспортёров и мониторинга «чёрного ящика» в [курсе DevOps](../../devops/08-observability/04-blackbox-exporters.html).
