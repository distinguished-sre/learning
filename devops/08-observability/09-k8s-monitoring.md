---
layout: lesson
title: "Мониторинг в Kubernetes: kube-prometheus-stack"
topic: 8
lesson: "8.9"
time: "3 ч"
---

## Зачем это нужно

В Docker Compose ты писал `prometheus.yml` руками и перечислял цели: «забирай метрики с `notes:8080`». В Kubernetes так не выйдет. Поды (pod, минимальная единица запуска, [урок 5.2](../05-kubernetes/02-pods-deployments.md)) приходят и уходят, и у каждого нового пода новый IP-адрес:

```text
targets: ["10.244.0.12:8080", "10.244.0.13:8080"]    # утром: оба пода живы, метрики идут
```

После перезапуска у подов будут другие адреса, а в списке останутся старые: Prometheus будет стучаться в пустоту. Поэтому в кластере он должен сам спрашивать у Kubernetes, кто сейчас жив.

Сам кластер тоже требует наблюдения: под перезапускается по кругу, на узле кончается память, Deployment не может поднять нужное число копий. Поэтому сразу после кластера обычно ставят `kube-prometheus-stack`: один Helm-пакет ([урок 5.9](../05-kubernetes/09-helm.md)), внутри которого Prometheus, Grafana, Alertmanager и датчики кластера уже соединены между собой. Свои сервисы команды подключают одним небольшим манифестом (YAML-файлом с описанием объекта Kubernetes).

Шаг проекта: в кластер `kind-notes` ставится стек мониторинга (namespace `monitoring`, отдельный раздел кластера), а чарт `helm/notes` получает `ServiceMonitor` и `PrometheusRule` (chart 0.3.0, appVersion 0.7.0). `ServiceMonitor` это заявка «собирай метрики вот с этого сервиса», `PrometheusRule` это правила алертов.

## Что нужно знать

- [Урок 5.3: Service и DNS кластера](../05-kubernetes/03-services-dns.md): Service (постоянный адрес для набора подов) и labels (ярлыки на объектах). ServiceMonitor находит поды через Service и его labels.
- [Урок 5.9: Helm](../05-kubernetes/09-helm.md): Helm ставит программы в кластер «пакетами» (чартами). Им мы поставим стек и расширим чарт `helm/notes`.
- [Урок 5.11: HPA и metrics-server](../05-kubernetes/11-scaling-hpa.md): metrics-server это маленькая служба кластера, которая помнит только текущую загрузку подов (для `kubectl top` и автомасштабирования), как табло «сейчас на весах столько-то» без журнала. Чем она отличается от полноценного мониторинга, разберём в теории.
- [Урок 8.2: Prometheus](02-prometheus-basics.md): scrape (периодический сбор метрик), target (цель сбора), страница `/metrics`.
- [Урок 8.3: PromQL](03-promql.md): язык запросов, `rate`, агрегации.
- [Урок 8.5: Alertmanager](05-alertmanager.md): правила алертов и runbook.
- [Урок 8.6: Grafana](06-grafana-dashboards.md): дашборды и datasource.

## Картина целиком

Список целей, написанный руками, в кластере быстро устаревает. Поэтому конфиг Prometheus не пишут вручную: его создаёт **Prometheus Operator**. Оператор (operator) это программа внутри кластера, которая читает твои объекты-описания и настраивает по ним другую программу. Для сервиса ты описываешь **ServiceMonitor** («собирай метрики с сервиса с такими ярлыками»), а оператор сам пересобирает конфиг. Про операторов подробнее [урок 9.2](../09-secrets-gitops/02-vault-k8s-eso.md).

Ярлык (label) это пара `ключ: значение` на объекте Kubernetes, как наклейка на папке: по наклейкам объекты находят друг друга ([урок 5.3](../05-kubernetes/03-services-dns.md)).

```mermaid
flowchart TD
    %% look app: APP OP | file: OBJ | watch: PROM AM GR | user: H
    subgraph CH["Твой чарт helm/notes"]
        APP["Deployment и Service"]
        OBJ["Описания<br>ServiceMonitor, PrometheusRule"]
    end
    subgraph KPS["kube-prometheus-stack, ns monitoring"]
        OP["Prometheus Operator"]
        PROM["Prometheus"]
        AM["Alertmanager"]
        GR["Grafana"]
    end
    OBJ -->|"описания"| OP
    OP -->|"пишет конфиг"| PROM
    PROM -->|"находит поды через Service"| APP
    PROM --> AM --> H["Люди"]
    PROM --> GR
```

## Теория

### Зачем нужен весь стек, а не один Prometheus

Prometheus хранит и считает метрики, но кто-то должен их отдавать: про сервер, про объекты Kubernetes, про контейнеры. `kube-prometheus-stack` ставит всё это одной командой:

- **Prometheus Operator**: следит за объектами мониторинга и пишет конфиг Prometheus;
- **Prometheus** и **Alertmanager** (рассылка алертов, [урок 8.5](05-alertmanager.md)), их создаёт оператор;
- **Grafana** с готовыми дашбордами кластера;
- **node-exporter**: метрики самого сервера. Это DaemonSet, то есть по поду на каждом узле ([урок 5.8](../05-kubernetes/08-jobs-cronjob-daemonset.md));
- **kube-state-metrics**: превращает состояние объектов Kubernetes в метрики;
- готовые правила алертов и recording rules (они заранее считают выражение и сохраняют результат новой метрикой).

Источники цифр чаще всего и путают:

| Вопрос | Кто отвечает | Пример метрики |
|---|---|---|
| Сколько CPU и памяти съел контейнер? | cAdvisor (встроен в kubelet, агент Kubernetes на узле) | `container_memory_working_set_bytes` |
| Насколько загружен сам сервер? | node-exporter | `node_cpu_seconds_total` |
| Сколько копий должно быть и сколько готово? | kube-state-metrics | `kube_deployment_status_replicas_available` |
| Последние значения для `kubectl top` и HPA? | metrics-server | истории нет, метрик Prometheus не даёт |

metrics-server из [урока 5.11](../05-kubernetes/11-scaling-hpa.md) помнит только последнее значение, поэтому графиков за неделю не построит.

Например, Deployment `notes` просит 3 копии, а живы две. kube-state-metrics публикует `kube_deployment_spec_replicas{deployment="notes"} 3` и `kube_deployment_status_replicas_available{deployment="notes"} 2`. Готовое правило стека `KubeDeploymentReplicasMismatch` сравнивает их и поднимает алерт, если расхождение держится дольше 15 минут. cAdvisor и node-exporter этого не знают: они измеряют потребление, а не то, что должно быть.

> **Главное:** Prometheus хранит и считает, а отдают метрики разные компоненты: cAdvisor про контейнеры, node-exporter про узлы, kube-state-metrics про объекты.
{: .key}

### CRD: как научить Kubernetes новым словам

Kubernetes из коробки знает Pod, Service, Deployment и другие типы, а слова «мониторить» в нём нет. Добавляет его **CRD** (Custom Resource Definition, определение пользовательского ресурса): ты регистрируешь новый тип объекта, и Kubernetes хранит его так же, как свои. Но хранить не значит что-то делать: объект должен прочитать оператор. Без него `ServiceMonitor` останется просто записью.

Стек при установке регистрирует CRD (проверишь командой `kubectl get crd`). Главных типов три: `ServiceMonitor` («собирай метрики с подов за этим Service»), `PodMonitor` (то же напрямую по подам) и `PrometheusRule` (правила). Ты кладёшь такой объект в чарт своего приложения, оператор превращает его в кусок `scrape_configs` (список целей в конфиге Prometheus) и просит перечитать конфиг. Поэтому команда, которая владеет сервисом, владеет и его мониторингом.

Минимальный ServiceMonitor:

```yaml
apiVersion: monitoring.coreos.com/v1   # группа и версия CRD: «новое слово» из словаря оператора
kind: ServiceMonitor                   # тип объекта
metadata:
  name: notes
  labels:
    release: kps                       # имя Helm-релиза стека (`kps`), по нему Prometheus выбирает объекты
spec:
  selector:                            # какие Service мониторить: по их ярлыкам
    matchLabels:
      app.kubernetes.io/name: notes
  endpoints:
    - port: http                       # ИМЯ порта в Service (не номер)
      path: /metrics
```

Читается так: найди Service с ярлыком `app.kubernetes.io/name=notes`, возьми порт по имени `http` и раз за интервалом забирай с адресов подов `/metrics`.

> **Главное:** CRD добавляет новые типы объектов, а работает связка «CRD, оператор и Prometheus»: сам ServiceMonitor лишь описание.
{: .key}

> **Проверь понимание:** зачем стеку нужны CRD, если Prometheus можно настроить обычным файлом?

<details markdown="1">
<summary>Ответ</summary>

С CRD каждая команда описывает мониторинг своего приложения отдельным объектом рядом с ним, а оператор сам собирает общий конфиг. Иначе при каждом новом сервисе пришлось бы править центральный файл руками.

</details>

### Как Prometheus находит цель: три ярлыка и одно имя

У Prometheus в настройках сказано: «читай только объекты с ярлыком `release=kps`». Это как разбор почты по метке: письмо без метки не вызывает ошибки, его просто никто не читает. Поэтому такие поломки трудно заметить.

```mermaid
flowchart TD
    %% look watch: P | file: SM | net: SV | app: T
    P["Prometheus<br>serviceMonitorSelector: release=kps"] -->|"1. только release=kps"| SM["ServiceMonitor<br>selector.matchLabels: app.kubernetes.io/name=notes"]
    SM -->|"2. Service с этим ярлыком"| SV["Service notes<br>порт name: http, ns из namespaceSelector"]
    SV -->|"3. port: http, по ИМЕНИ порта"| T["Поды за Service<br>10.244.0.12:8080/metrics, target в /targets"]
```

Три условия должны сойтись одновременно:

1. У ServiceMonitor есть ярлык, который ждёт Prometheus (`serviceMonitorSelector`), у нас `release: kps`.
2. Ярлыки Service подходят под `selector.matchLabels`, а Service лежит в namespace из `namespaceSelector`.
3. В `endpoints[].port` написано **имя** порта из Service.

Требование про `release` это настройка чарта: `serviceMonitorSelectorNilUsesHelmValues` по умолчанию `true` (такие же есть для PodMonitor и PrometheusRule). С `false` Prometheus брал бы все объекты кластера, и любой namespace мог бы подключить свои цели и правила. Поэтому оставляем по умолчанию и пишем ярлык явно.

> **Прикинь сам:** в Service порт объявлен как `port: 8080` без `name`. Можно ли в ServiceMonitor написать `port: 8080`?
{: .predict}

Нет, `endpoints[].port` это имя порта. Дай порту `name: http` в Service и ссылайся на него, иначе target не появится.

Осторожно: `kubectl get servicemonitor` показывает только то, что объект есть. Работает ли он, видно на странице `/targets` Prometheus.

> **Главное:** цель находится по трём совпадениям: ярлык `release`, ярлык Service и имя порта.
{: .key}

### Цепочка от метрики до алерта и PrometheusRule

`PrometheusRule` это те же правила, что ты писал в файле в [уроке 8.5](05-alertmanager.md), только объектом в чарте, и выкатываются они вместе с приложением. Правила про боль пользователя (доля 5xx, задержка) и ссылку на инструкцию дежурного (`runbook_url` в аннотации алерта) держат в чарте сервиса. Общие правила инфраструктуры (`KubePodCrashLooping`, `KubeDeploymentReplicasMismatch`, `NodeFilesystemSpaceFillingUp`) уже есть в стеке, их не дублируют.

```mermaid
flowchart TD
    %% look app: M O | watch: C AM | bad: A | time: W | user: H
    M["/metrics приложения"] -->|"по ServiceMonitor"| O["Оператор<br>обновляет конфиг Prometheus"]
    O --> C["Prometheus<br>считает метрики"]
    C -->|"правила из PrometheusRule"| R{"Правило истинно дольше for?"}
    R -->|да| A["Алерт"] --> AM["Alertmanager"] --> RT["Маршрут"] --> H["Человек"]
    R -->|нет| W["Ждём следующей проверки"]
```

Любое звено может сломаться молча, поэтому проверяй от цели: target в Prometheus, ServiceMonitor, ярлык и имя порта.

В задании 3 будут два правила. `record: notes:http_errors:ratio5m` делит скорость 5xx-запросов на скорость всех: из 100 запросов в секунду 7 с 5xx дают 0,07. `alert: NotesHighErrorRate` срабатывает, если эта доля выше 0.05 дольше `for: 5m`. Если правило есть, а алерта нет, проверь ярлык `release`, даёт ли выражение данные и выдержан ли `for`.

> **Главное:** правило алерта это объект `PrometheusRule`, а алерт идёт по цепочке до человека только после выдержки `for`.
{: .key}

> **Проверь понимание:** сработал `KubePodCrashLooping`, а метрики самого приложения пропали. Откуда алерт берёт данные?

<details markdown="1">
<summary>Ответ</summary>

Из kube-state-metrics (`kube_pod_container_status_waiting_reason{reason="CrashLoopBackOff"}`). Он живёт независимо от `/metrics` приложения, которое в CrashLoop не отвечает.

</details>

### Ресурсы и хранение: почему стек «тяжёлый»

Prometheus, Grafana, Alertmanager, оператор и kube-state-metrics вместе просят порядка 1-2 ГБ памяти, и на ноутбуке с kind это заметно. Поэтому в `values` (файле настроек чарта) мы делаем три вещи:

1. Отключаем сбор с etcd, scheduler, controller-manager и kube-proxy: в kind они для этого недоступны и висели бы в `/targets` красными.
2. Задаём небольшие `requests` (сколько ресурсов резервируется поду).
3. Кладём данные Prometheus на PVC (запрос на диск, [урок 5.5](../05-kubernetes/05-storage-statefulset-postgres.md)), а не в `emptyDir`, иначе перезапуск пода сотрёт историю. Срок хранения (`retention`) ограничиваем тремя днями.

> **Прикинь сам:** почему Prometheus в стеке это StatefulSet с PVC, а не Deployment без диска?
{: .predict}

StatefulSet даёт устойчивое имя и свой PVC каждой копии, и после перезапуска под получает тот же диск. В Deployment без диска история пропадала бы вместе с подом.

Осторожно: `retention: 3d` ограничивает время, а не размер. Вырастет число серий в десять раз, и диск заполнится раньше срока. Поэтому рядом ставят `retentionSize`: при достижении размера старые блоки удаляются.

> **Главное:** стек просит 1-2 ГБ, поэтому в `values` задают лимиты, срок хранения и том для данных.
{: .key}

### Метрика up: как Prometheus сообщает, что цель не отвечает

Упавшее приложение перестаёт отдавать метрики, и пустой график легко принять за «всё спокойно». Поэтому при каждом сборе Prometheus сам пишет метрику `up` для цели: `1`, если `/metrics` получен, `0`, если нет ([урок 8.2](02-prometheus-basics.md)). Ярлыки у неё те же, что у цели: `job` (для ServiceMonitor это имя Service), `instance`, `namespace`, `pod`.

Здесь есть тонкость. Под не отвечает: `up` равен `0`. Но если под удалён и цель исчезла из списка, строки `up` больше нет, и условие `== 0` молчит. Поэтому `NotesTargetDown` из задания 3 написан так: `up{job="notes"} == 0 or absent(up{job="notes"})`. `absent(...)` возвращает 1, когда серии нет вообще. Алерт на долю 5xx в такой ситуации не поможет: метрик нет, и делить нечего.

Различай две поломки. Нет цели в `/targets`: Prometheus не знает про неё (ярлык, имя порта, namespace). Цель DOWN: знает, но достучаться не может (`path`, порт, сетевая политика, приложение упало).

> **Главное:** `up` пишет сам Prometheus, и `0` означает «сбор не удался», а не «пусто, значит спокойно».
{: .key}

> **Проверь понимание:** `up` равен 1, а метрик `notes_*` нет. Что это значит?

<details markdown="1">
<summary>Ответ</summary>

`/metrics` отвечает, но метрик с префиксом `notes_` там нет: цель ведёт не на то приложение или приложение отдаёт только служебные. Посмотри `/metrics` через `kubectl port-forward`.

</details>

### ServiceMonitor или PodMonitor: через что искать поды

ServiceMonitor ищет поды через Service: берёт список адресов, который Kubernetes держит для него (Endpoints, новая замена называется EndpointSlice). Поды, не прошедшие readiness-пробу ([урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)), в списке тоже есть с пометкой `notReady`, и метрики с них собираются так же. PodMonitor пропускает Service и выбирает поды по ярлыкам, порт указывают в `podMetricsEndpoints`.

Поэтому для приложения с Service бери ServiceMonitor, а PodMonitor для долгоживущих подов без него. Если селектор Service не совпал с ярлыками подов, список адресов пуст и ServiceMonitor собирать нечего. При пропавшей цели смотри и `kubectl get endpoints -n notes notes`.

> **Прикинь сам:** CronJob каждую ночь запускает под на 30 секунд, Service у него нет. Как получить метрики?
{: .predict}

Prometheus собирает раз в 15-60 секунд и короткий Job может не застать. Удалась задача или упала, покажет kube-state-metrics, например `kube_job_status_failed`.

> **Главное:** ServiceMonitor ищет через Service, PodMonitor прямо по подам, и нужный выбирают по наличию Service.
{: .key}

### Как Prometheus узнаёт о подах: service discovery

Адрес пода живёт только пока жив сам под, поэтому Prometheus узнаёт адреса сам. Это называется **обнаружением сервисов** (service discovery). У Kubernetes есть центральный справочник, **API-сервер** (API server): к нему обращается `kubectl`, и он знает обо всех объектах кластера. Prometheus подписывается у него на изменения и пересобирает список целей, когда под появился или исчез. Собирает он только то, что ему описали через ServiceMonitor или PodMonitor.

```text
$ kubectl get pods -n notes -o wide
NAME                     READY   STATUS    IP
notes-7c9d8b6f5-4xk2p    1/1     Running   10.244.0.12
notes-7c9d8b6f5-m8z7q    1/1     Running   10.244.0.13

$ kubectl rollout restart deploy/notes -n notes
$ kubectl get pods -n notes -o wide
NAME                     READY   STATUS    IP
notes-5b8f4d7c6-h2v9s    1/1     Running   10.244.0.21
notes-5b8f4d7c6-t6w4n    1/1     Running   10.244.0.22
```

`-o wide` добавляет колонку IP, а `rollout restart` пересоздаёт поды Deployment по очереди. Имена и адреса сменились, а ярлыки Service остались, и Prometheus держится за них. История удалённых подов при этом остаётся в базе.

> **Главное:** адреса подов меняются, поэтому Prometheus спрашивает у API Kubernetes актуальный список, а не хранит его.
{: .key}

### Helm-релиз, namespace и ярлык release: откуда берётся `kps`

Чарт это шаблон, а **релиз** (release) это его конкретная установка под своим именем. Команда `helm install kps <чарт> -n monitoring` значит: установи чарт, назови установку `kps`, положи в namespace `monitoring`. Имя релиза и имя namespace это разные вещи.

Шаблоны стека подставляют имя релиза в ярлык `release: kps` и его же прописывают в `serviceMonitorSelector`. Чужие объекты Helm этим ярлыком не помечает, на своих ServiceMonitor ты ставишь его сам. Назовёшь релиз `monitoring`, и Prometheus будет ждать `release: monitoring`, а скопированный из урока ServiceMonitor молча проигнорирует. Что он ждёт, покажет `kubectl get prometheus -n monitoring -o yaml`, поле `serviceMonitorSelector`.

> **Прикинь сам:** в кластере два стека: `kps` в namespace `monitoring` и `team-a` в namespace `team-a`. Чей Prometheus подберёт ServiceMonitor с `release: team-a`?
{: .predict}

Только тот, чей селектор ищет `release: team-a`, то есть Prometheus релиза `team-a`.

> **Главное:** `kps` это имя релиза Helm, оно попадает в ярлык `release`, и при смене имени цели молча пропадают.
{: .key}

### Серия и кардинальность: что именно занимает память

Память Prometheus зависит от числа серий. **Серия** (time series) это метрика с конкретным набором ярлыков, а **кардинальность** (cardinality) это общее число серий. Она растёт перемножением: 3 пути, 4 кода и 10 подов дают 120 серий одной метрики.

Добавь ярлык `user_id` на 10 000 пользователей, и серий станет 1 200 000: память пухнет, под падает с `OOMKilled`. Поэтому в ярлык кладут значения из короткого, заранее известного списка, а не идентификаторы пользователя, заказа или IP клиента.

<div class="viz" data-viz="chart" data-level="danger" data-focus="С user_id" data-type="bar" data-x="Без user_id,С user_id" data-series='[{"name":"Число серий одной метрики","values":[120,1200000],"unit":"шт"}]' data-x-label="Набор ярлыков" data-y-label="Серий" data-unit="шт" data-explain="Один лишний ярлык раздул метрику в 10 000 раз. 3 пути, 4 кода и 10 подов дают 120 серий. Ярлык user_id на 10 000 пользователей умножает их до 1 200 000."></div>

Число запросов тут ни при чём: миллион запросов в секунду с одним набором ярлыков это всё та же одна серия.

> **Главное:** серий столько, сколько сочетаний ярлыков, и в ярлыки кладут короткие заранее известные списки.
{: .key}

### Интервал сбора: почему данные «опаздывают»

Сломал приложение, а на графике ещё красиво и алерт молчит. Это не баг: Prometheus собирает метрики раз в интервал (`scrapeInterval`, в стеке 30 секунд, в нашем ServiceMonitor мы поставим 15). Чаще собирать можно, но вырастут диск и память. А до сообщения добавляются ещё проверка правил (обычно раз в 30 секунд), `for` и `group_wait` в Alertmanager (по умолчанию 30 секунд).

Под упал в 12:00:05 при сборе раз в 30 секунд. Следующий сбор в 12:00:30 даст `up = 0`, и проверка правил увидит это, допустим, в 12:00:45. С `for: 2m` алерт загорится около 12:02:45 (без учёта проверки правил было бы 12:02:30), и ещё `group_wait`. Всего около 3 минут 10 секунд от поломки до сообщения, и это нормально.

<div class="viz" data-viz="obs-scrape" data-interval="30"></div>

Сдвинь момент поломки сразу после обхода и посмотри, сколько ждать следующего сбора.

> **Прикинь сам:** сбор раз в 30 секунд, `for: 1m`. Какое самое позднее время до срабатывания, если учитывать только эти два числа?
{: .predict}

Примерно 30 + 60 = 90 секунд. Проверка правил добавит ещё до 30, а `group_wait` в этот подсчёт не входит.

> **Главное:** от поломки до сообщения проходят минуты: интервал сбора плюс `for` плюс проверка правил.
{: .key}

### Порядок установки и почему метрики выключены по умолчанию

Без CRD Helm не сможет создать ServiceMonitor и остановит всю установку с ошибкой `no matches for kind "ServiceMonitor" in version "monitoring.coreos.com/v1"`: такого слова в кластере нет. Поэтому в `values.yaml` чарта `helm/notes` метрики выключены (`metrics.enabled: false`), а в `values-dev.yaml` для кластера со стеком включены. Шаблон обёрнут в `if`, и при `false` объект не рисуется. Порядок такой: сначала стек, потом чарт с включённым флагом.

Осторожно: Helm ставит CRD из каталога `crds/` чарта только при первой установке и не обновляет при `upgrade`. При переходе на новую версию стека CRD применяют отдельно (`kubectl apply --server-side`).

> **Главное:** сначала стек с CRD, потом чарт с ServiceMonitor, поэтому метрики по умолчанию выключены.
{: .key}

## Практика

Перед началом освободи порты и память. Compose-мониторинг занимает 9090 и 3000, которые понадобятся `port-forward`, а `proxy` занимает 80 и 443, нужные узлам kind. Останови оба стека и запусти узлы кластера:

```bash
cd ~/notes
docker compose -f monitoring/compose.yml stop
docker compose stop
docker start $(kind get nodes --name notes)
```

Теперь убедись, что кластер жив и приложение развёрнуто релизом `notes` (урок 5.9).

Две команды-проверки. `kubectl config current-context` печатает, к какому кластеру сейчас подключён `kubectl` (нужно `kind-notes`, иначе поставишь стек не туда). `helm list -n notes` показывает Helm-релизы в namespace `notes` (`-n` это namespace).

```bash
kubectl config current-context
helm list -n notes
```

```text
kind-notes
NAME    NAMESPACE       REVISION        UPDATED                                 STATUS          CHART           APP VERSION
notes   notes           4               2026-09-29 09:12:44.51 +0300 MSK        deployed        notes-0.2.0     0.4.1
```

**Как читать вывод:** первая строка это контекст. В таблице `REVISION` (номер выкатки: растёт при каждом `helm upgrade`), `STATUS deployed` (релиз установлен), `CHART` (версия чарта) и `APP VERSION` (версия приложения внутри). У тебя ревизия и время будут другими, нужен `deployed`. Приложение в кластере пока старое (`0.4.1`), на `0.7.0` чарт переедет в задании 2.

Образ 0.7.0 из урока 8.8 загрузи в узлы заранее, под тем именем, которое просит чарт ([урок 5.9](../05-kubernetes/09-helm.md)). Если локального `notes:0.7.0` нет, сначала собери его: `docker build -t notes:0.7.0 .`.

```bash
docker tag notes:0.7.0 ghcr.io/<github-user>/notes:0.7.0
kind load docker-image ghcr.io/<github-user>/notes:0.7.0 --name notes
```

### Если у тебя 8 ГБ

Стек и приложение вместе в 8 ГБ тесны. Не поднимай Loki и Tempo, оставь в кластере одну реплику `notes` и в values ниже уменьши `retention` до `2d`. Alertmanager можно выключить (`alertmanager.enabled: false`), но тогда пропустишь часть задания 3.

### Задание 1. Ставим kube-prometheus-stack

**Цель.** Развернуть стек в namespace `monitoring` с минимальными ресурсами и открыть Prometheus и Grafana.

**Предскажи:** сколько подов будет в namespace `monitoring` после установки и какой из них DaemonSet?

<details markdown="1">
<summary>Ответ</summary>

Обычно 6-7: оператор, Prometheus (StatefulSet), Alertmanager (StatefulSet), Grafana, kube-state-metrics и node-exporter (по одному на узел, это DaemonSet). При одном узле kind получится 6 подов, на трёх узлах из урока 5.1 восемь: node-exporter стоит на каждом.

</details>

**Шаги.**

1. Создай файл `monitoring/k8s/values-kps.yaml`:

```yaml
# Значения для kube-prometheus-stack 91.8.2 под учебный кластер kind
fullnameOverride: kps   # короткие имена объектов: kps-prometheus, kps-grafana вместо длинных

# Компоненты control-plane в kind недоступны для scrape, отключаем
kubeEtcd:
  enabled: false
kubeScheduler:
  enabled: false
kubeControllerManager:
  enabled: false
kubeProxy:
  enabled: false

prometheus:
  prometheusSpec:
    retention: 3d
    retentionSize: 4GB   # потолок по размеру: ниже размера тома (5Gi), иначе диск кончится раньше срока
    resources:
      requests:
        cpu: 100m
        memory: 400Mi
      limits:
        memory: 800Mi
    storageSpec:
      volumeClaimTemplate:
        spec:
          accessModes: ["ReadWriteOnce"]
          resources:
            requests:
              storage: 5Gi

alertmanager:
  alertmanagerSpec:
    resources:
      requests:
        cpu: 10m
        memory: 50Mi

grafana:
  admin:
    existingSecret: grafana-admin   # пароль лежит в Secret, а не в файле values
    userKey: admin-user
    passwordKey: admin-password
  resources:
    requests:
      cpu: 50m
      memory: 128Mi

kube-state-metrics:
  resources:
    requests:
      cpu: 10m
      memory: 32Mi

prometheusOperator:
  resources:
    requests:
      cpu: 50m
      memory: 64Mi
```

2. Создай Secret с паролем Grafana (значение генерируется и в файл values не попадает), добавь репозиторий и поставь чарт с закреплённой версией:

```bash
kubectl create namespace monitoring
kubectl create secret generic grafana-admin -n monitoring \
  --from-literal=admin-user=admin \
  --from-literal=admin-password="$(openssl rand -hex 12)"
```

Разбор команд. `helm repo add <имя> <адрес>` подключает каталог чартов, как «добавить магазин приложений». `helm repo update` скачивает свежий список. В `helm install`: `kps` это имя релиза (оно же попадёт в ярлык `release: kps`), `prometheus-community/kube-prometheus-stack` это «каталог/чарт», `--version 91.8.2` закрепляет версию (без неё завтра поставится другая), `--namespace monitoring --create-namespace` ставит в отдельный namespace (мы уже создали его ради Secret, ключ это терпит), `-f` читает наши значения, `--wait --timeout 8m` ждёт до 8 минут, пока поды станут готовы.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
helm install kps prometheus-community/kube-prometheus-stack \
  --version 91.8.2 \
  --namespace monitoring --create-namespace \
  -f monitoring/k8s/values-kps.yaml \
  --wait --timeout 8m
```

3. Проверь поды и CRD:

`kubectl get crd` печатает все зарегистрированные CRD, а `| grep monitoring.coreos.com` оставляет только те, что принёс оператор.

```bash
kubectl get pods -n monitoring
kubectl get crd | grep monitoring.coreos.com
```

4. Открой интерфейсы (в двух терминалах). `kubectl port-forward svc/<Service> <локальный порт>:<порт Service>` пробрасывает порт Service на твой компьютер, пока команда работает. Терминал занят, остановка Ctrl+C:

```bash
kubectl port-forward -n monitoring svc/kps-prometheus 9090:9090
kubectl port-forward -n monitoring svc/kps-grafana 3000:80
```

**Что должно получиться.**

```text
NAME                                     READY   STATUS    RESTARTS   AGE
alertmanager-kps-alertmanager-0          2/2     Running   0          2m
kps-grafana-6f7c9d8b5-x2k4p              3/3     Running   0          2m
kps-kube-state-metrics-7d9c6b5f4-9tqzd   1/1     Running   0          2m
kps-operator-5b8f7c6d9-lm8vw             1/1     Running   0          2m
kps-prometheus-node-exporter-4hkxs       1/1     Running   0          2m
prometheus-kps-prometheus-0              2/2     Running   0          2m
alertmanagerconfigs.monitoring.coreos.com   2026-09-29T07:20:11Z
alertmanagers.monitoring.coreos.com         2026-09-29T07:20:11Z
podmonitors.monitoring.coreos.com           2026-09-29T07:20:11Z
probes.monitoring.coreos.com                2026-09-29T07:20:11Z
prometheusagents.monitoring.coreos.com      2026-09-29T07:20:11Z
prometheuses.monitoring.coreos.com          2026-09-29T07:20:11Z
prometheusrules.monitoring.coreos.com       2026-09-29T07:20:11Z
scrapeconfigs.monitoring.coreos.com         2026-09-29T07:20:11Z
servicemonitors.monitoring.coreos.com       2026-09-29T07:20:11Z
thanosrulers.monitoring.coreos.com          2026-09-29T07:20:11Z
```

**Как читать вывод:** в колонке `READY` `2/2` значит «два контейнера из двух готовы» (в поде Prometheus рядом работает контейнер, перечитывающий конфиг), а `3/3` у Grafana это основной контейнер и два вспомогательных (они подгружают дашборды и источники данных из ConfigMap). `STATUS Running` и `RESTARTS 0` это норма. Вывод снят для одного узла: на трёх узлах строк `node-exporter` будет три. Имена подов с хвостом (`x2k4p`) случайные, у тебя будут другие; у StatefulSet имена с номером (`-0`). В списке CRD дата это момент регистрации.

На `http://localhost:9090/targets` десяток целей в состоянии UP, в Grafana на `http://localhost:3000` (логин `admin`, пароль из Secret: `kubectl get secret grafana-admin -n monitoring -o jsonpath='{.data.admin-password}' | base64 -d`) есть папка дашбордов Kubernetes.

**Объясни себе.**
- Почему Prometheus - StatefulSet, а не Deployment (урок 5.5)?
- Зачем отключены `kubeEtcd` и `kubeScheduler` и что случится, если оставить включёнными?

**Типичные ошибки.**
- `Error: INSTALLATION FAILED: context deadline exceeded`: не хватило времени или памяти, поды Pending. Смотри `kubectl get pods -n monitoring` и `kubectl describe pod`, увеличь Docker-ресурсы или включи режим 8 ГБ.
- `Error: INSTALLATION FAILED: cannot reuse a name that is still in use`: релиз `kps` уже есть. Используй `helm upgrade --install` или `helm uninstall kps -n monitoring`.
- Цели etcd и scheduler в состоянии DOWN с `connection refused`: не отключены в values, поправь и сделай `helm upgrade`.

### Задание 2. Подключаем «Заметки» через ServiceMonitor

Манифесты ServiceMonitor и PrometheusRule собери по образцам. В первом проследи селекторы, порт и путь до `/metrics`, во втором разбери запрос и условие срабатывания. Внутренности установленного стека мониторинга можно отложить; твою настройку должны подтвердить найденный target, полученные метрики и проверенный алерт.

**Цель.** Добавить в чарт `helm/notes` шаблон ServiceMonitor, включаемый флагом, и увидеть цель `notes` в Prometheus.

**Предскажи:** если создать ServiceMonitor без label `release: kps`, появится ли цель в `/targets`? Что покажет `kubectl get servicemonitor`?

<details markdown="1">
<summary>Ответ</summary>

Цели не будет. `kubectl get servicemonitor -n notes` покажет объект как ни в чём не бывало, ошибок нет: Prometheus просто не выбирает его своим `serviceMonitorSelector` (по умолчанию требуется `release: kps`).

</details>

**Шаги.**

1. Убедись, что порт в Service назван. В `helm/notes/templates/service.yaml` порт должен быть таким (изменена только строка `name`):

{% raw %}
```yaml
  ports:
    - name: http          # имя порта нужно ServiceMonitor
      port: 8080
      targetPort: 8080
```
{% endraw %}

2. Добавь в `helm/notes/values.yaml` блок:

```yaml
# Метрики (урок 8.9)
metrics:
  enabled: false
  serviceMonitor:
    enabled: false
    interval: 15s
    # label, по которому Prometheus выбирает ServiceMonitor (имя релиза стека)
    release: kps
```

3. Шаблоны метрик берут имя объекта из хелпера `notes.fullname`, которого в чарте ещё нет. Допиши его в конец `helm/notes/templates/_helpers.tpl`:

{% raw %}
```yaml
{{- define "notes.fullname" -}}
{{ .Release.Name }}
{{- end }}
```
{% endraw %}

   Затем создай `helm/notes/templates/servicemonitor.yaml`:

{% raw %}
```yaml
{{- if and .Values.metrics.enabled .Values.metrics.serviceMonitor.enabled }}
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: {{ include "notes.fullname" . }}
  labels:
    {{- include "notes.labels" . | nindent 4 }}
    release: {{ .Values.metrics.serviceMonitor.release }}
spec:
  selector:
    matchLabels:
      {{- include "notes.selectorLabels" . | nindent 6 }}
  namespaceSelector:
    matchNames:
      - {{ .Release.Namespace }}
  endpoints:
    - port: http
      path: /metrics
      interval: {{ .Values.metrics.serviceMonitor.interval }}
{{- end }}
```
{% endraw %}

4. Открой Prometheus проход к приложению. Политика чарта из [урока 5.12](../05-kubernetes/12-k8s-security.md) пускает на 8080 только `envoy-gateway-system`. В `helm/notes/templates/networkpolicy.yaml` в блоке `ingress`, в списке `from`, добавь второй элемент:

{% raw %}
```yaml
        - namespaceSelector:          # Prometheus забирает /metrics
            matchLabels:
              kubernetes.io/metadata.name: monitoring
```
{% endraw %}

5. Подними версию чарта: в `Chart.yaml` `version: 0.3.0`, `appVersion: "0.7.0"`, а в `values.yaml` поставь `config.APP_VERSION: "0.7.0"`. Проверь рендер и обнови релиз:

`helm lint` проверяет чарт на ошибки до выкатки. `helm upgrade <релиз> <папка чарта>` обновляет релиз, `--set ключ=значение` переопределяет значение из `values.yaml` на один запуск. `kubectl get servicemonitor` показывает объекты нового типа так же, как поды.

```bash
helm lint helm/notes
helm upgrade notes helm/notes -n notes \
  --set metrics.enabled=true --set metrics.serviceMonitor.enabled=true
kubectl get servicemonitor -n notes
```

6. В `http://localhost:9090/targets` найди цель `serviceMonitor/notes/notes/0`. Выполни запрос:

```promql
sum by (path, status) (rate(notes_http_requests_total[5m]))
```

**Что должно получиться.**

```text
Release "notes" has been upgraded. Happy Helming!
NAME    AGE
notes   6s
```

**Как читать вывод:** `Happy Helming!` означает, что обновление прошло. `AGE` показывает, сколько живёт объект. Главное здесь не вывод, а страница `/targets`.

В `/targets` цель в состоянии UP (`1/1 up`) с адресом вида `10.244.0.12:8080/metrics`. PromQL возвращает серии с `path="/notes"` после нескольких запросов к приложению.

**Объясни себе.**
- Откуда Prometheus узнал IP подов, если ты нигде их не писал?
- Почему в `matchLabels` берём selector-labels, а не все labels чарта?

**Типичные ошибки.**
- `Error: UPGRADE FAILED: unable to build kubernetes objects from current manifest: resource mapping not found for name: "notes" namespace: "notes" from "": no matches for kind "ServiceMonitor" in version "monitoring.coreos.com/v1"`: CRD стека не установлены (задание 1 не выполнено). Поставь стек.
- Цель `DOWN` с `context deadline exceeded`: политика не пускает namespace `monitoring` (шаг 4).
- `UPGRADE FAILED` со словами `conflict with "kubectl-..."`: поле после уроков 5.x правили через `kubectl`. Добавь к `helm upgrade` флаг `--force-conflicts`.
- Цель есть, но `DOWN` и `Error: 404`: неверный `path`. Приложение отдаёт метрики на `/metrics`.
- Цели нет, объект создан: нет label `release: kps` или порт в Service без имени (разбор в блоке «Сломай и почини»).

### Задание 3. PrometheusRule: алерт на долю 5xx

**Цель.** Добавить правила как объект Kubernetes и увидеть их в Prometheus.

**Предскажи:** ты добавишь правило и в Prometheus UI на вкладке Alerts оно появится через сколько: мгновенно, несколько секунд или после рестарта пода? Почему?

<details markdown="1">
<summary>Ответ</summary>

Через несколько секунд, рестарт не нужен. Оператор следит за объектами `PrometheusRule`, сам обновляет ConfigMap с правилами, а sidecar `config-reloader` в поде Prometheus перечитывает их.

</details>

**Шаги.**

1. Добавь в `values.yaml` под `metrics:` ключ для правил (правила включаются тем же `metrics.enabled`, отдельного ключа не заводим) и создай `helm/notes/templates/prometheusrule.yaml`. Шаблон Prometheus с `$labels` экранируем, чтобы Helm его не разворачивал. Адрес `runbook_url` это пример: так выглядит адрес runbook в твоём репозитории, подставь свой:

{% raw %}
```yaml
{{- if .Values.metrics.enabled }}
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: {{ include "notes.fullname" . }}
  labels:
    {{- include "notes.labels" . | nindent 4 }}
    release: {{ .Values.metrics.serviceMonitor.release }}
spec:
  groups:
    - name: notes.rules
      rules:
        - record: notes:http_errors:ratio5m
          expr: |
            sum(rate(notes_http_requests_total{status=~"5..", path!~"/healthz|/readyz|/metrics"}[5m]))
            /
            sum(rate(notes_http_requests_total{path!~"/healthz|/readyz|/metrics"}[5m]))
        - alert: NotesHighErrorRate
          expr: notes:http_errors:ratio5m > 0.05
          for: 5m
          labels:
            severity: critical
          annotations:
            summary: "Доля 5xx у Заметок выше 5% уже 5 минут"
            runbook_url: "https://github.com/<github-user>/notes/blob/main/docs/runbooks/NotesHighErrorRate.md"
        - alert: NotesTargetDown
          expr: up{job="{{ include "notes.fullname" . }}"} == 0 or absent(up{job="{{ include "notes.fullname" . }}"})
          for: 2m
          labels:
            severity: critical
          annotations:
            summary: "Prometheus не может собрать метрики с {{ "{{ $labels.instance }}" }}"
{{- end }}
```
{% endraw %}

2. Обнови релиз и проверь:

```bash
helm upgrade notes helm/notes -n notes \
  --set metrics.enabled=true --set metrics.serviceMonitor.enabled=true
kubectl get prometheusrule -n notes
```

3. На `http://localhost:9090/alerts` найди группу `notes.rules` и оба алерта в состоянии Inactive. Затем выполни `notes:http_errors:ratio5m` в Graph.

**Что должно получиться.**

```text
NAME    AGE
notes   5s
```

В интерфейсе алерты `NotesHighErrorRate` и `NotesTargetDown` в состоянии Inactive (зелёные). Запрос `notes:http_errors:ratio5m` возвращает 0 или `no data`, если 5xx-ответов ещё не было (это нормально), а без всякого трафика `NaN`.

**Объясни себе.**
- Почему правило `NotesTargetDown` смотрит на метрику `up`, а не на метрики приложения?
- Чем этот алерт отличается от `KubePodCrashLooping` из стека?

**Типичные ошибки.**
- `Error: UPGRADE FAILED: parse error at (notes/templates/prometheusrule.yaml:N): undefined variable "$labels"`: не экранирован шаблон `$labels.instance`, Helm попытался развернуть его сам. Оборачивай Prometheus-шаблоны в строку-литерал Helm (см. пример выше).
- Правило создано, но в `/alerts` его нет: нет label `release: kps` на `PrometheusRule` (те же причины, что у ServiceMonitor).
- `... admission webhook "prometheusrulevalidate.monitoring.coreos.com" denied the request: Rules are not valid`: синтаксическая ошибка в `expr`, проверь PromQL в Graph.

### Задание 4. Шаг проекта: chart 0.3.0 и выкат метрик

**Цель.** Закрепить состояние проекта: чарт `helm/notes` версии 0.3.0 с метриками включаемыми через values, приложение 0.7.0 в кластере.

**Предскажи:** какие три ресурса появятся в namespace `notes` после `helm upgrade` с включёнными метриками, которых там не было раньше?

<details markdown="1">
<summary>Ответ</summary>

`ServiceMonitor/notes`, `PrometheusRule/notes` и (косвенно) новая ревизия релиза Helm. Deployment и Service не изменятся, кроме имени порта в Service.

</details>

**Шаги.**

1. Включи метрики по умолчанию для кластера в `helm/notes/values-dev.yaml` (в `values.yaml` они остаются `false`, чтобы чарт ставился и без стека):

```yaml
metrics:
  enabled: true
  serviceMonitor:
    enabled: true
```

2. Убедись, что в `Chart.yaml` версия 0.3.0 и appVersion 0.7.0, и выкати:

```bash
helm lint helm/notes -f helm/notes/values-dev.yaml
helm upgrade --install notes helm/notes -n notes -f helm/notes/values-dev.yaml
helm list -n notes
kubectl get servicemonitor,prometheusrule -n notes
```

3. Сгенерируй немного трафика и посмотри на дашборд. В Grafana (`Dashboards -> Kubernetes / Compute Resources / Namespace (Pods)`) выбери namespace `notes`.

Здесь нам нужен только трафик, поэтому идём по простому http на порт 80 и подставляем имя заголовком `Host` (шлюз выбирает маршрут по нему). В уроке 8.10 мы проверяем сам вход, поэтому там https и `--resolve`.

```bash
for i in $(seq 1 30); do curl -s -o /dev/null -H 'Host: notes.lab' http://127.0.0.1/notes; done
```

4. Зафиксируй в git:

```bash
git add monitoring/k8s helm/notes
git commit -m "8.9: kube-prometheus-stack, ServiceMonitor и PrometheusRule (chart 0.3.0)"
```

**Что должно получиться.**

```text
NAME    NAMESPACE       REVISION        UPDATED                                 STATUS          CHART           APP VERSION
notes   notes           7               2026-09-29 10:05:31.20 +0300 MSK        deployed        notes-0.3.0     0.7.0
NAME                                           AGE
servicemonitor.monitoring.coreos.com/notes     20s

NAME                                        AGE
prometheusrule.monitoring.coreos.com/notes  20s
```

Номер `REVISION` растёт с каждым `helm upgrade`: от ревизии 4 в начале практики три обновления (задания 2, 3 и 4) дают 7. У тебя число будет своё, важно, что оно выросло. Сверь результат: `helm template notes helm/notes --set metrics.enabled=true --set metrics.serviceMonitor.enabled=true | grep -A8 "kind: ServiceMonitor"` печатает ServiceMonitor так, как его отрисует Helm, без установки в кластер.

**Объясни себе.**
- Почему метрики выключены в `values.yaml` и включены в `values-dev.yaml`?
- Что сломается у человека без стека, если бы флаг был включён по умолчанию (подсказка: ошибка из задания 2)?

**Типичные ошибки.**
- `Error: rendered manifests contain a resource that already exists`: ServiceMonitor создан руками через `kubectl apply`. Удали его (`kubectl delete servicemonitor notes -n notes`) и повтори `helm upgrade`.
- В Grafana дашборд пуст: не выбран namespace `notes` в переменной или ещё не прошло 1-2 минуты после первого scrape.

## Сломай и почини

Поломка делается скриптом, он меняет объекты в кластере `kind-notes`. Сценарий 1, 2 или 3; `fix` возвращает всё как было. Скрипт лежит в репозитории курса, поэтому не качай его из сети по одной ссылке, а возьми из локального клона: `git clone` ниже скачивает репозиторий целиком в `~/learning-course`. Читать скрипт до диагностики не нужно: в нём ответ. После упражнения прочитай его, чтобы увидеть, что именно он менял.

```bash
git clone --depth 1 https://github.com/distinguished-sre/learning.git ~/learning-course 2>/dev/null || git -C ~/learning-course pull -q
bash ~/learning-course/devops/project/notes/break/8.9/break.sh 1
```

Разбери причину, исправь вручную, а если запутался, выполни `bash ~/learning-course/devops/project/notes/break/8.9/break.sh fix`. Потом можно взять другой номер.

### Симптом

Ты выкатил изменения, `helm upgrade` прошёл без ошибок, а Prometheus чего-то не видит: нет цели `notes`, либо цель есть, но пустая, либо алерты не появились в `/alerts`. Дашборд и алерты по «Заметкам» пусты, при этом приложение отвечает 200.

### Гипотезы

1. Оператор не выбрал объект: label не совпадает с `serviceMonitorSelector` Prometheus.
2. ServiceMonitor не находит порт: у порта Service нет имени или оно другое.
3. `PrometheusRule` не загружен: нет нужного label, либо ошибка в выражении.
4. Приложение действительно не отдаёт `/metrics` или Service не выбирает поды.

### Проверки

```bash
# 1. Что именно выбирает Prometheus по label
kubectl get prometheus -n monitoring kps-prometheus -o jsonpath='{.spec.serviceMonitorSelector}{"\n"}{.spec.ruleSelector}{"\n"}'

# 2. Какие label у наших объектов
kubectl get servicemonitor,prometheusrule -n notes --show-labels

# 3. Есть ли у Service именованный порт и endpoints
kubectl get svc notes -n notes -o jsonpath='{.spec.ports}{"\n"}'
kubectl get endpointslices -n notes -l kubernetes.io/service-name=notes

# 4. Что говорит сам Prometheus (в /targets и /config), логи оператора
kubectl logs -n monitoring deploy/kps-operator --tail=30
```

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**Сценарий 1: ServiceMonitor не находится.** Селектор Prometheus `{"matchLabels":{"release":"kps"}}`, а у объекта label `release` нет или в нём другое значение. Исправление: вернуть `release: kps` (значение `metrics.serviceMonitor.release`) и сделать `helm upgrade`. Альтернатива на стороне стека: `serviceMonitorSelectorNilUsesHelmValues: false`, тогда Prometheus выбирает все ServiceMonitor, но это ослабляет изоляцию.

**Сценарий 2: порт без имени.** `endpoints[].port: http`, а в Service у порта нет `name` (или он назван `web`). Объект принимается, target не появляется. Исправление: дать порту в Service имя `http` и выкатить.

**Сценарий 3: PrometheusRule не загружен.** Нет label `release: kps` (селектор `ruleSelector`) либо объект отклонён валидацией. Исправление: вернуть label, проверить PromQL в Graph, затем `kubectl get prometheusrule -n notes` и вкладка Alerts.

Общий алгоритм: цепочка снизу вверх, target в `/targets` -> label на объекте -> имя порта -> endpoints у Service -> `/metrics` через `kubectl port-forward`.

</details>

## ИИ в помощь

Общие правила работы с ИИ-помощником собраны на странице [«ИИ-помощник»](../../load-tester/ai.md), здесь только сценарии этой темы.

**Задача:** найти, почему ServiceMonitor не создаёт цель.

```text
ServiceMonitor notes создан, но в Prometheus Targets цели нет. У ServiceMonitor ярлык release=monitoring, стек поставлен как release kps, у Service порт назван web, а в endpoints указан port: http. Назови все причины по порядку проверки.
```
{: .wrap}

**Проверь ответ:** должны быть названы ярлык `release` (нужен `kps`) и имя порта (`http` не совпадает с `web`). Типичная ошибка: советовать перезапустить Prometheus или проверить номер порта вместо имени.

**Задача:** посчитать кардинальность.

```text
У метрики 4 пути, 5 кодов ответа и 8 подов. Сколько серий? Что будет, если добавить ярлык request_id с миллионом значений? Что стоит делать вместо этого?
```
{: .wrap}

**Проверь ответ:** 4 × 5 × 8 = 160 серий, с `request_id` получатся миллионы, и идентификаторы в ярлык не кладут. Проверь арифметику сам.

**Задача:** оценить задержку алерта.

```text
Сбор раз в 30 секунд, правило проверяется раз в 30 секунд, for: 2m. Через сколько после поломки человек получит сообщение в худшем случае? Покажи слагаемые.
```
{: .wrap}

**Проверь ответ:** около 30 + 30 + 120 секунд плюс доставка. Типичная ошибка: назвать только `for` и забыть остальные слагаемые.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| kube-prometheus-stack | Один Helm-чарт, который ставит Prometheus, Alertmanager, Grafana и датчики кластера |
| Prometheus Operator | Программа, которая сама пишет конфиг Prometheus по объектам ServiceMonitor и PrometheusRule |
| CRD (Custom Resource Definition) | Регистрация нового типа объектов в Kubernetes |
| ServiceMonitor | Объект «собирай метрики с подов за этим Service» |
| PodMonitor | То же, но выбирает поды напрямую, без Service |
| PrometheusRule | Объект с правилами алертов и recording rules |
| recording rule | Правило, которое заранее считает выражение и хранит результат как новую метрику |
| node-exporter | Датчик метрик сервера (узла), по одному на узел |
| kube-state-metrics | Публикует состояние объектов Kubernetes как метрики |
| cAdvisor | Часть kubelet, считает потребление ресурсов контейнерами |
| metrics-server | Хранит только последние значения для `kubectl top` и HPA |
| label (ярлык) | Пара `ключ: значение` на объекте, по ней объекты выбирают друг друга |
| retention | Срок хранения данных в Prometheus |
| оператор (operator) | Программа в кластере, которая по описаниям-объектам сама настраивает другую программу (здесь Prometheus) |
| манифест | YAML-файл с описанием объекта Kubernetes |
| service discovery | Автоматический поиск целей: Prometheus спрашивает у API-сервера, какие поды сейчас есть |
| API-сервер | Центральный справочник Kubernetes: знает все объекты, к нему обращается `kubectl` |
| релиз (Helm release) | Имя конкретной установки чарта, например `kps` |
| серия (time series) | Метрика с конкретным набором ярлыков, один «график» в базе |
| scrape interval | Пауза между сборами метрик с одной цели (в стеке 30 секунд) |
| кардинальность | Общее число серий; растёт перемножением значений ярлыков |
| PVC | Запрос на диск, чтобы данные пережили перезапуск пода |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Вопросы с пометкой «часто» задают почти на каждом собеседовании по теме урока: начни с них.

{% include interview.html %}

## Проверено на версиях

- Не прогонялось: кластер и стек не запускались, выводы `kubectl` и `helm` показаны по документации; шаблоны чарта проверены чтением. Каталог `helm/notes` ты создал сам в уроке 5.9 и дополняешь в этом уроке, поэтому готового каталога в репозитории курса нет, а `helm lint` здесь не прогонялся: запусти его у себя (`helm lint helm/notes`) до `helm upgrade`
- kube-prometheus-stack: chart 91.8.2
- Helm: v4 (см. урок 5.9)
- Kubernetes: kind, кластер `notes`, версия узла не закреплена, проверь актуальную версию на странице проекта
- Приложение «Заметки»: 0.7.0 (app v7), chart `helm/notes` 0.3.0
- `break.sh`: `shellcheck` без замечаний, не запускался

## Итог урока: ты умеешь

- [ ] умею поставить kube-prometheus-stack с закреплённой версией и своим values
- [ ] умею объяснить, что делают Prometheus Operator, kube-state-metrics и node-exporter
- [ ] умею подключить приложение через ServiceMonitor и проверить цель в `/targets`
- [ ] умею описать алерт и recording rule объектом PrometheusRule в чарте
- [ ] умею находить причину, по которой ServiceMonitor не находится (label, имя порта, namespace)
- [ ] умею открывать Prometheus и Grafana кластера через `kubectl port-forward`
- [ ] умею включать метрики в чарте флагом и не ломать установку без стека

За рамками урока остались вещи, которые появятся на проде: хранение метрик дольше нескольких дней (для этого используют Thanos или Mimir, куда Prometheus отправляет данные через `remote_write`), маршруты Alertmanager через объект `AlertmanagerConfig`, сетевые политики для доступа Prometheus к подам других namespace и несколько Prometheus на разные команды. Начни с документации kube-prometheus-stack и со значений `prometheus.prometheusSpec`, которые мы здесь тронули.

**Дальше:** [Урок 8.10: Service mesh: Istio ambient](10-service-mesh-istio.md)
