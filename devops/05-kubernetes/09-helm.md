---
layout: lesson
title: "Helm: упаковываем «Заметки» в чарт"
topic: 5
lesson: "5.9"
time: "4 ч"
---

{% raw %}

## Зачем это нужно

К этому уроку «Заметки» описаны четырьмя отдельными манифестами (**манифест**, manifest: YAML-файл с описанием объекта Kubernetes): Deployment, Service, ConfigMap и HTTPRoute. Ты писал их в уроках 5.2, 5.3, 5.4 и 5.6.

Теперь нужно второе окружение, `dev` рядом с `prod`. Самое простое это скопировать файлы и поправить пару строк:

```text
prod/deployment.yaml:   хост notes.lab       реплик 3   образ 0.4.1
dev/deployment.yaml:    хост dev.notes.lab   реплик 1   образ 0.4.1
```

Через месяц копий будет три, правки разойдутся, и никто не вспомнит, чем `prod` отличается от `dev` намеренно, а чем случайно. Helm («штурвал») собирает YAML из шаблонов и отправляет его в кластер. Манифест становится **шаблоном** (template) с пропусками, как дашборд Grafana с переменной `$server`, а значения пропусков лежат в маленьком отдельном файле.

Ещё Helm даёт то, чего нет у `kubectl apply`: **историю установок** и **откат** (rollback), возврат к прошлой рабочей версии одной командой. Выкатил плохую версию, набрал `helm rollback` и не ищешь в панике вчерашние файлы.

На работе почти всё чужое (мониторинг, сбор метрик и прочее) ставят готовыми **чартами** (chart, «пакет» Helm с шаблонами внутри), и свои сервисы команды упаковывают так же. В задании 6 ты поставишь чужой чарт сам.

Шаг проекта: «Заметки» переезжают в чарт `helm/notes` версии 0.1.0, релиз `notes` ставится в namespace `notes`, а старые манифесты приложения удаляются из `k8s/base/`.

## Что нужно знать

- [Урок 5.2: Pod и Deployment](02-pods-deployments.md): чарт генерирует Deployment, нужно понимать его поля (`replicas`, `selector`, `template`).
- [Урок 5.3: Service и DNS](03-services-dns.md): Service `notes` находит поды по меткам (labels, пары «ключ: значение» на объекте), метки понадобятся в хелперах. **Хелпер** (helper) это кусок шаблона, который записан один раз и вызывается по имени из других шаблонов, как функция; разберём ниже.
- [Урок 5.4: Вход в кластер](04-ingress-gateway.md): Gateway `notes-gw` и HTTPRoute, который мы упакуем в чарт.
- [Урок 5.6: ConfigMap и Secret](06-config-secrets.md): ConfigMap `notes-config` переезжает в чарт, а Secret `notes-db` остаётся снаружи.
- [Урок 5.7: Пробы, ресурсы, rolling update](07-probes-resources-rollouts.md): пробы и ресурсы переезжают в шаблон. Rolling update это постепенная замена старых подов новыми без остановки сервиса: сначала поднимается новый, потом гасится старый.
- [Урок 5.8: Job, CronJob, DaemonSet](08-jobs-cronjob-daemonset.md): CronJob бэкапа остаётся платформенным манифестом.

## Картина целиком

Helm работает как дашборд Grafana с переменными: заготовка одна, а сервер и окружение подставляются отдельно.

- **Чарт** (chart): каталог с шаблонами манифестов.
- **Values** (значения): то, что подставляется в пропуски, файл `values.yaml`.
- **Релиз** (release): чарт, установленный в кластер под именем.
- **Ревизия** (revision): номер версии релиза, каждое обновление даёт новую.

Вот весь путь от файлов до кластера:

```mermaid
flowchart LR
    %% look file: CH V T | app: API | data: S
    subgraph M["твоя машина: helm/notes/"]
        CH["Chart.yaml"]
        V["values.yaml<br>values-dev.yaml"]
        T["templates/<br>deployment, service, ..."]
    end
    V --> R
    T --> R
    R["Рендер в памяти: обычный YAML<br>шаблоны + значения, helm upgrade --install"] -->|"YAML"| API["API-сервер кластера<br>создаёт Deployment, Service, ..."]
    R -->|"записывает «ревизия 1»"| S["Secret<br>sh.helm.release.v1.notes.v1"]
```

Главное: Helm работает **на твоей машине**. Он подставляет значения в шаблоны (это **рендер**, render), получает обычный YAML и отправляет его в **API-сервер**, «приёмную» кластера ([урок 5.1](01-why-k8s-cluster.md)), как `kubectl apply`. Отдельной программы Helm внутри кластера нет, а запись «установлена ревизия 1» лежит в обычном Secret.

## Теория

### Зачем нужен Helm: проблема копий

Kubernetes принимает только готовый YAML, без переменных и условий. Для двух окружений это значит две копии, и они живут отдельной жизнью: в одну внесли исправление, в другую забыли. А у `kubectl apply` нет памяти: вернуться на вчерашнее он не умеет.

Helm делает четыре вещи:

1. **Шаблонизация:** подставляет значения в шаблоны.
2. **Упаковка:** собирает шаблоны и значения по умолчанию в чарт, который можно положить в реестр и поставить в другом кластере.
3. **Учёт:** помнит, что и с какими значениями установлено.
4. **Откат:** возвращает состояние прошлой ревизии.

Хост `notes.lab` сейчас написан прямо в HTTPRoute. С Helm там стоит пропуск, и для `dev` значение задают при установке: `--set gateway.host=dev.notes.lab`. Файл шаблона один.

Helm часто называют «менеджером пакетов Kubernetes», но запущенным приложением управляет сам Kubernetes. Удали `helm` с ноутбука, и поды с Service продолжат жить, пропадут только удобные обновление и откат.

> **Главное:** Helm работает на твоей машине: рендерит шаблоны в YAML и отправляет его в API-сервер, а внутри кластера отдельной программы нет.
{: .key}

### Чарт: что внутри каталога

Чарт это договорённость о структуре каталога: Helm знает, где искать паспорт, значения и шаблоны. Для «Заметок» дерево такое:

```text
helm/notes/
├── Chart.yaml            паспорт чарта: имя, версия чарта, версия приложения
├── values.yaml           значения по умолчанию (то, что вписывается в пропуски)
├── values-dev.yaml       значения для окружения dev, переопределяют часть умолчаний
└── templates/            шаблоны манифестов
    ├── _helpers.tpl      общие «кусочки» для повторного использования (не манифест)
    ├── configmap.yaml
    ├── deployment.yaml
    ├── service.yaml
    └── httproute.yaml
```

- `Chart.yaml` обязателен, без него каталог не чарт.
- `values.yaml` есть почти всегда, но Helm его не требует.
- Всё из `templates/`, что не начинается с `_`, Helm считает манифестом и отправляет в кластер. Исключение `NOTES.txt` (его создаёт `helm create`): это подсказка, Helm печатает её после установки и при `helm install --dry-run=client`.
- Файл с подчёркиванием (`_helpers.tpl`) хранит именованные «кусочки» для других шаблонов.
- `values-dev.yaml` сам не читается, его передают флагом `-f`.

`Chart.yaml` нашего чарта:

```yaml
apiVersion: v2                                 # формат чарта (v2 у Helm 3 и 4)
name: notes                                    # имя чарта; по нему релиз называют по умолчанию
description: Приложение Заметки (без БД, Gateway и секретов)   # для людей
type: application                              # application ставится в кластер, library только даёт шаблоны другим чартам
version: 0.1.0                                 # версия шаблонов; растёт, когда меняешь чарт
appVersion: "0.4.1"                            # версия приложения; у нас это тег образа notes:0.4.1
```

Версии бери в кавычки: без них YAML прочитает `1.10` как число `1.1`.

Осторожно: файлы в `templates/` написаны на языке шаблонов Go, поэтому `kubectl apply -f` их не примет: наткнётся на `{{` и вернёт ошибку разбора YAML.

> **Прикинь сам:** ты положил в `templates/` файл `notes.tpl` с Deployment. Попадёт ли он в кластер? А если назвать его `_notes.yaml`?
{: .predict}

`notes.tpl` попадёт: манифестом считается любой файл без подчёркивания в начале имени, расширение не важно. `_notes.yaml` манифестом не станет.

> **Главное:** в чарте обязателен `Chart.yaml`; `values.yaml` есть почти всегда, но Helm его не требует. В кластер уходит всё из `templates/`, что не начинается с `_` (кроме `NOTES.txt`).
{: .key}

### Values: значения и их приоритет

Значения лежат отдельно от шаблонов, поэтому отличие `dev` от `prod` это два маленьких файла, а не две копии приложения.

Слоёв три, и чем ближе значение к моменту запуска, тем оно сильнее:

```mermaid
flowchart TD
    %% look file: A B | cmd: C | main: C
    A["1. values.yaml чарта<br>самые слабые: умолчания"] -->|"перекрываются"| B["2. файлы из -f (по порядку)<br>-f values-dev.yaml -f values-local.yaml"]
    B -->|"перекрываются"| C["3. --set ключ=значение<br>самые сильные: разовые правки в командной строке"]
```

Вложенные значения складываются по ключам. Если в `values.yaml` есть `config.LOG_LEVEL` и `config.PORT`, а в `values-dev.yaml` только `config.LOG_LEVEL`, то `PORT` останется. Списки, наоборот, заменяются целиком.

Посчитаем итог для команды:

```bash
helm template notes helm/notes -f helm/notes/values-dev.yaml --set replicaCount=5
```

| Ключ | values.yaml | values-dev.yaml | --set | Итог |
|---|---|---|---|---|
| `replicaCount` | 3 | 2 | 5 | 5 (побеждает `--set`) |
| `config.LOG_LEVEL` | info | debug | нет | debug (побеждает файл) |
| `config.PORT` | "8080" | нет | нет | "8080" (осталось умолчание) |
| `gateway.host` | notes.lab | нет | нет | notes.lab |

Осторожно: `--set config.PORT=8080` даст число, а переменной окружения нужна строка (поможет `quote`, о нём дальше). И через месяц никто не вспомнит, с каким `--set` ставили релиз, поэтому постоянные отличия держи в файле и в git.

> **Проверь понимание:** в `values.yaml` `replicaCount: 3`, в `values-dev.yaml` 2. Сколько реплик даст `helm template notes helm/notes` без `-f`?

<details markdown="1">
<summary>Ответ</summary>

Три. `values-dev.yaml` сам не подключается, без `-f` работают только умолчания из `values.yaml`.

</details>

> **Главное:** слои значений от слабого к сильному: `values.yaml`, файлы `-f` по порядку, `--set`; вложенные ключи складываются, списки заменяются целиком.
{: .key}

### Шаблон: как подставляются значения

Всё внутри `{{ ... }}` Helm вычисляет, остальной текст печатает как есть. Данные берутся из трёх «папок», их имена начинаются с точки:

```text
.Values     значения из values.yaml, -f и --set      .Values.replicaCount
.Release    данные об установке                      .Release.Name  (имя релиза)
                                                     .Release.Namespace
                                                     .Release.Service  (всегда "Helm")
.Chart      данные из Chart.yaml                     .Chart.Name  .Chart.Version  .Chart.AppVersion
```

Путь читается слева направо: `.Values.gateway.host` это «в Values возьми gateway, в нём host». Черта `|` (**пайп**) работает как в bash: `{{ .Values.gateway.host | quote }}` передаёт значение в функцию `quote`, и та оборачивает его в кавычки.

В нашем `deployment.yaml` строка `replicas: {{ .Values.replicaCount }}` при `-f values-dev.yaml` превращается в `replicas: 2`. А вот строка с образом:

```yaml
image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
```

`image.repository` даёт `ghcr.io/CHANGE_ME/notes`. `image.tag` пуст (`""`), поэтому `default` берёт запасное значение `.Chart.AppVersion`. Итог: `image: "ghcr.io/CHANGE_ME/notes:0.4.1"`.

Осторожно: подставляется просто текст, и после подстановки YAML должен остаться правильным. `yes` и `on` без кавычек некоторые разборщики читают как «истина», а `8080` как число, поэтому строки для переменных окружения и меток пропускай через `quote`.

> **Главное:** внутри `{{ }}` доступны `.Values`, `.Release` и `.Chart`; пайп `|` передаёт результат в функцию вроде `default` или `quote`.
{: .key}

### Конструкции шаблонов: условия, циклы, функции

Иногда объект нужен не всегда, список надо перебрать, а значение обязано быть задано. Вот весь набор, который тебе понадобится:

```yaml
# 1. Подстановка значения
replicas: {{ .Values.replicaCount }}

# 2. Значение по умолчанию: берётся правая часть, если левая пуста
image: {{ .Values.image.tag | default .Chart.AppVersion }}

# 3. Обязательное значение: если пусто, рендер останавливается с сообщением
- {{ required "нужен gateway.host" .Values.gateway.host | quote }}

# 4. Цикл по словарю: для каждой пары ключ-значение печатаем строку
{{- range $k, $v := .Values.config }}
{{ $k }}: {{ $v | quote }}
{{- end }}

# 5. Условие (в нашем чарте не нужно, приводим для примера)
{{- if .Values.gateway.host }}
# ... блок печатается, только если host задан
{{- end }}

# 6. Вставка целой структуры как YAML с нужным отступом
resources:
  {{- toYaml .Values.resources | nindent 12 }}
```

- `$k` и `$v` это переменные цикла: в них по очереди попадают ключ и значение.
- Дефис в `{{-` убирает пробелы и перевод строки перед скобками, в `-}}` после них.
- `toYaml` превращает структуру из values обратно в текст YAML.
- `nindent 12` переводит строку и сдвигает каждую строку блока на 12 пробелов.

Число для `nindent` равно глубине, на которой должен стоять вставляемый блок:

```text
spec:                       уровень 0
  template:                 2 пробела
    spec:                   4
      containers:           6
        - name: notes       8  (это элемент списка)
          resources:        10 (поле контейнера)
            requests:       12 <-- сюда должны встать ключи из toYaml
```

Итог после вставки (`toYaml` сортирует ключи по алфавиту, на смысл это не влияет):

```yaml
          resources:
            limits:
              cpu: 200m
              memory: 128Mi
            requests:
              cpu: 50m
              memory: 64Mi
```

Осторожно: неверное число в `nindent` самая частая поломка шаблонов, и она бывает тихой. При `nindent 10` `helm template` отработает без ошибок, а `limits` и `requests` окажутся полями контейнера. Поймает это валидатор схемы `kubeconform` (задание 5): `additional properties 'limits', 'requests' not allowed`.

> **Прикинь сам:** в `values.yaml` нет `gateway.host`. Чем `required` здесь лучше, чем `default`?
{: .predict}

`required` остановит рендер с сообщением ещё до обращения к кластеру. `default` молча подставил бы выдуманное значение, и приложение уехало бы с чужим хостом.

> **Главное:** `default` задаёт запасное значение, `required` останавливает рендер, `range` перебирает, `toYaml` с `nindent` вставляет блок на нужной глубине.
{: .key}

### Хелперы: define и include

Одни и те же метки нужны в каждом объекте, а копировать их по файлам значит снова плодить копии. Поэтому кусок записывают один раз в `_helpers.tpl` и вызывают по имени, как функцию. Это и есть **хелпер** (helper):

```yaml
{{- define "notes.labels" -}}
app.kubernetes.io/name: notes
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end }}
```

`define` объявляет кусок, а `{{- include "notes.labels" . | nindent 4 }}` вставляет его со сдвигом на 4 пробела. Точка после имени передаёт хелперу корневые данные, без неё внутри не будет `.Release` и `.Chart`. `printf` склеивает имя и версию. В Deployment получится:

```yaml
  labels:
    app.kubernetes.io/name: notes
    app.kubernetes.io/instance: notes
    app.kubernetes.io/version: "0.4.1"
    app.kubernetes.io/managed-by: Helm
    helm.sh/chart: notes-0.1.0
```

В чарте два хелпера: `notes.labels` (все метки) и `notes.selectorLabels` (одна метка `app.kubernetes.io/name: notes`, для селектора). Зачем два, разберёшь в задании 2.

Осторожно: в чужих чартах встретишь `template`, но пиши `include`: только его результат можно передать по пайпу в `nindent`. И начинай имя хелпера с названия чарта: имена общие для всех зависимостей, и чужой хелпер легко перекрыть.

> **Главное:** `define` объявляет кусок в `_helpers.tpl`, `include` вызывает его и передаёт контекст (точку), а имя начинают с названия чарта.
{: .key}

### Релиз, ревизия и история

Установленный экземпляр чарта называется **релиз** (release): у него есть имя (у нас `notes`) и namespace. Один чарт можно поставить много раз под разными именами. Каждая установка или обновление создаёт **ревизию** (revision) с очередным номером.

Ревизии лежат в кластере, по одному Secret (объект для чувствительных данных, урок 5.6) типа `helm.sh/release.v1` на каждую: `sh.helm.release.v1.notes.v1`, `...v2`. Внутри чарт, значения, итоговый манифест и статус.

```text
helm upgrade --install (1-й раз)     ревизия 1  deployed
helm upgrade (новые значения)        ревизия 1  superseded   ревизия 2  deployed
helm upgrade (плохой образ)          ревизия 2  superseded   ревизия 3  deployed (или failed)
helm rollback notes 2                ревизия 3  superseded   ревизия 4  deployed  "Rollback to 2"
```

`deployed` это текущая ревизия, `superseded` заменена новой, `failed` не удалась, `pending-install` и `pending-upgrade` значат, что операция идёт или оборвалась. Откат не стирает историю: он берёт манифест старой ревизии и записывает его как **новую**.

`helm list` показывает релизы, `helm history` их ревизии:

```text
$ helm list -n notes
NAME    NAMESPACE   REVISION   STATUS     CHART        APP VERSION
notes   notes       3          deployed   notes-0.2.0  0.4.1

$ helm history notes -n notes
REVISION   STATUS       CHART        DESCRIPTION
1          superseded   notes-0.1.0  Install complete
2          superseded   notes-0.1.0  Upgrade complete
3          deployed     notes-0.2.0  Upgrade complete
```

Осторожно: откат возвращает только то, что описано в манифестах. Данные в базе, миграции схемы и файлы на дисках он не трогает. Если новая версия успела изменить таблицы, старый образ их не вернёт.

> **Проверь понимание:** что случится, если удалить Secret с историей релиза?

<details markdown="1">
<summary>Ответ</summary>

Поды и Service продолжат работать, но Helm забудет о релизе: `helm list` его не покажет, откатиться будет нельзя, а повторный `install` упрётся в уже существующие объекты.

</details>

> **Главное:** релиз это установленный чарт под именем, ревизия это номер версии; история лежит в Secret `helm.sh/release.v1`, а откат не возвращает данные в базе.
{: .key}

### Команды Helm: от безопасных к опасным

| Команда | Что делает | Кластер нужен | Риск |
|---|---|---|---|
| `helm lint` | Проверяет чарт статически: синтаксис, обязательные поля | нет | нулевой |
| `helm template` | Рендерит шаблоны и печатает готовый YAML | нет | нулевой |
| `helm install` | Ставит новый релиз | да | меняет кластер |
| `helm upgrade --install` | Ставит, если релиза нет; обновляет, если есть | да | меняет кластер |
| `helm history` | Показывает ревизии | да | нулевой |
| `helm get values / manifest` | Показывает значения и манифест установленного релиза | да | нулевой |
| `helm rollback` | Возвращает состояние прошлой ревизии | да | меняет кластер |
| `helm uninstall` | Удаляет все объекты релиза | да | опасно |

В CI пишут `upgrade --install`: команда **идемпотентна**, то есть одинаково работает и в первый раз, и в сотый. Обычный `install` при живом релизе упадёт с `cannot reuse a name that is still in use`.

Полезные флаги:

- `-n notes` (`--namespace`): где ставить и искать релиз;
- `-f файл` и `--set ключ=значение`: значения;
- `--wait`: вернуть управление, только когда ресурсы готовы (для Deployment это поды в Ready);
- `--timeout 3m`: сколько ждать, по умолчанию 5 минут;
- `--rollback-on-failure`: при неудаче откатить на прошлую рабочую ревизию, заодно включает `--wait`. В Helm 3 и старых статьях это `--atomic`, в Helm 4 старое имя принимается с предупреждением.

Главный инструмент отладки: `helm template notes helm/notes -n notes`. Блоки в выводе разделены `---`, а комментарий `# Source: notes/templates/configmap.yaml` подсказывает шаблон. Если YAML сломан, добавь `--debug`: он напечатает и неправильный результат, и место найдётся по номеру строки из ошибки.

Осторожно: `helm lint` не сверяет результат со схемой Kubernetes и лишнее поле пропустит. Для этого над выводом `helm template` запускают `kubeconform`.

> **Главное:** `lint` и `template` ничего не меняют, `install`, `upgrade` и `rollback` меняют кластер, `uninstall` опасен. В CI пишут `upgrade --install`.
{: .key}

### Хуки

Иногда задачу надо выполнить до или после обновления, например миграцию схемы базы до запуска новых подов.

**Хук** (hook) это обычный манифест (чаще Job из урока 5.8) с аннотацией `helm.sh/hook`, в которой указан момент: `pre-install`, `pre-upgrade`, `post-install`, `post-upgrade` и другие. Helm запускает такой объект и ждёт, пока тот закончит. Упавший `pre-upgrade` останавливает обновление, новые поды не появляются.

В нашем чарте хуков нет, но в чужих они есть. Учти: `helm uninstall` объекты-хуки не удаляет. Чтобы они убирались после выполнения, задают `helm.sh/hook-delete-policy` (`hook-succeeded` или `hook-failed`) или TTL для Job.

> **Главное:** хук это манифест (чаще Job) с аннотацией `helm.sh/hook`; упавший `pre-upgrade` останавливает обновление, а `uninstall` хуки не удаляет.
{: .key}

### Версия чарта и версия приложения

`version` в `Chart.yaml` это версия шаблонов: поправил пробу, растёт она. `appVersion` это версия приложения (у нас тег образа `0.4.1`): вышел новый образ, растёт она. Поэтому чарт 0.1.1 с приложением 0.4.1 это нормально.

Чтобы делиться чартами, их кладут в **реестр** (registry), склад с адресом. Подходят **OCI-реестры** (`oci://ghcr.io/...`, те же, где лежат Docker-образы, с Helm 3.8) и классические репозитории с файлом `index.yaml`, как `podinfo` в задании 6.

У Helm 4 есть отличия от третьей версии: для новых релизов по умолчанию server-side apply (конфликты полей разбирает сервер) и плагины на WebAssembly. Для команд этого урока разница одна: имя флага `--rollback-on-failure`.

> **Главное:** `version` это версия шаблонов, `appVersion` это версия приложения; чарты хранят в реестрах, в том числе OCI.
{: .key}

### Рендер и проверка до установки

Ошибка в шаблоне (съехал отступ, не подставилось значение) вылезет при установке, а увидеть готовый YAML можно заранее и без кластера. Порядок такой: `helm lint`, потом `helm template`, потом установка.

Поменял `replicaCount` на 3 в `values.yaml`, а `helm template` показывает `replicas: 2`? Значит, значение пришло из слоя посильнее, из `-f` или `--set`.

Если `helm template` напечатал правильный YAML, а установка упала с ошибкой API-сервера, читай текст ошибки. Причина на стороне кластера: неверное поле, неизвестный тип ресурса или объект принадлежит другому владельцу.

> **Главное:** порядок такой: `lint`, `template`, потом `upgrade --install`; `lint` и `template` не ходят в кластер, поэтому схему проверяют отдельно `kubeconform`.
{: .key}

### Что происходит внутри `helm upgrade`

1. Helm читает чарт и значения и делает рендер.
2. Достаёт из Secret манифест текущей ревизии и сравнивает с новым.
3. Применяет объекты нового манифеста: меняются только отличающиеся поля, а объекты, пропавшие из манифеста, удаляются.
4. Записывает новую ревизию, а прошлой ставит `superseded`.
5. С `--wait` (или `--rollback-on-failure`) ждёт готовности подов.

Кто считает разницу на шаге 3, зависит от версии. Helm 3 сам строит патч: сравнивает старый манифест, новый и живой объект. Helm 4 для новых релизов отдаёт манифест целиком, а что менять, решает API-сервер (server-side apply). Режим задаёт флаг `--server-side=auto`, он запоминается в релизе, поэтому поставленный в Helm 3 релиз обновляется по-старому.

Поменял тег образа с `0.4.1` на `0.4.2`: отличие найдётся только в Deployment, и Kubernetes начнёт rolling update (постепенную замену подов, [урок 5.7](07-probes-resources-rollouts.md)).

> **Прикинь сам:** ты запустил `helm upgrade` с теми же значениями, что в текущей ревизии. Что произойдёт с подами?
{: .predict}

Ничего: манифест не изменился. Но в истории появится новая ревизия. А чтобы поды перезапускались при смене ConfigMap, в аннотацию пода кладут контрольную сумму этого файла, и тогда Deployment меняется вместе с конфигом (сделаешь в практике).

> **Главное:** Helm применяет объекты нового манифеста, а меняется только разница; ревизия растёт, даже если разницы нет.
{: .key}

### Чего в чарт не кладём

У объектов разный срок жизни, поэтому в чарте **только приложение**: Deployment, Service, ConfigMap, HTTPRoute. Платформа остаётся в `k8s/base/`:

- Namespace (`00-namespace.yaml`): существует до релиза и после него;
- Gateway (`30-envoyproxy.yaml`, `31-gateway.yaml`): общий для нескольких сервисов;
- PostgreSQL (`40-postgres.yaml`): база живёт годами, приложение выпускают часто;
- CronJob бэкапа (`60-pg-backup-cronjob.yaml`).

Проверь на вопросе: что сделает `helm uninstall notes`, если Postgres лежит в чарте? Удалит StatefulSet и под базы, то есть будет простой. Дальше два случая:

- PVC, которые StatefulSet создал по `volumeClaimTemplates` (урок 5.5), в манифесте релиза не записаны, и данные остаются.
- PVC, описанный в `templates/` отдельным объектом, входит в релиз и будет удалён. С ним пропадут и данные, если у StorageClass стоит `reclaimPolicy: Delete`.

От удаления объект (PVC, Secret) защищает аннотация `helm.sh/resource-policy: keep`, но чище вынести базу из чарта. В проде за базой часто следит **оператор** (operator): программа в кластере, которая сама делает реплики и бэкапы. Его ставят отдельно от приложения ([урок 9.2](../09-secrets-gitops/02-vault-k8s-eso.md)).

**Секреты тоже вне чарта.** Пароль из `values.yaml` попадёт в git, в вывод `helm get values` и в Secret релиза. Поэтому чарт ссылается на готовый Secret по имени (`existingSecret: notes-db`), а сам Secret создают отдельно, как в уроке 5.6.

Осторожно: `helm install` не ляжет поверх объектов, созданных через `kubectl apply`. Helm откажет с `invalid ownership metadata`: на них нет его меток владельца (`app.kubernetes.io/managed-by: Helm`, `meta.helm.sh/release-name`). Выходов два: удалить старые и поставить релиз (наш выбор, кластер учебный) или дописать метки и аннотации вручную («усыновить»), если простой недопустим.

> **Главное:** в чарт кладут только приложение; Namespace, Gateway, базу и секреты держат вне релиза, а пароли в `values.yaml` не пишут.
{: .key}

### Что ещё встретишь на работе

«Заметкам» это не понадобилось, но в чужих проектах и на собеседованиях встречается.

- **`helm diff upgrade`** из плагина `helm-diff` (`helm plugin install https://github.com/databus23/helm-diff`) показывает, что изменится в релизе, до самого `upgrade`. Helm 4 проверяет подпись плагина, и без подписи нужен `--verify=false`, так что ставь только то, чему доверяет команда.
- **`--dry-run=server`** (с Helm 3.13): API-сервер проверяет результат по-настоящему, но ничего не сохраняет. Ловит то, чего не видно в `helm template`: неизвестное поле, отсутствующий тип объекта.
- **Зависимости (subcharts).** Их перечисляют в `dependencies` в `Chart.yaml`, `helm dependency update` скачивает их в `charts/` и фиксирует версии в `Chart.lock`. Значения зависимости задают под ключом с её именем.
- **`values.schema.json`** описывает на языке JSON Schema, какие значения и каких типов ждёт чарт. Helm проверяет по нему при `lint`, `template`, `install` и `upgrade`.
- **Каталог `crds/`** держит CRD (расширения Kubernetes, как у Gateway API). Helm ставит их только при первой установке, не обновляет и не удаляет, поэтому новую версию применяют руками через `kubectl apply`.
- **`--reuse-values`** берёт значения прошлой ревизии и не замечает новые умолчания чарта. **`--reset-then-reuse-values`** сначала берёт новые умолчания, потом прошлые значения, потом твои `-f` и `--set`. Надёжнее всего каждый раз передавать файл через `-f`.
- **`--history-max`**: сколько ревизий хранить, по умолчанию 10.
- **`helm test`** запускает поды с аннотацией `helm.sh/hook: test`, например проверку, что сервис отвечает.
- **`--take-ownership`**: Helm забирает под управление объекты, созданные не им. **`--force-replace`** (в Helm 3 `--force`) пересоздаёт объекты вместо обновления, используй осознанно.

> **Главное:** на собеседовании чаще всего спрашивают `helm diff`, `values.schema.json`, `crds/` (Helm не обновляет CRD при upgrade) и `--reuse-values`.
{: .key}

## Практика

Кластер `kind-notes` из урока 5.1 запущен, в namespace `notes` работают Postgres, Envoy Gateway, Secret `notes-db` и Secret `notes-tls`, приложение развёрнуто манифестами `10-deployment.yaml`, `20-service.yaml`, `32-httproute.yaml`, `50-configmap.yaml` из `k8s/base/`. Все команды выполняются в `~/notes`.

Блоки «Что должно получиться» помечены как примерные там, где вывод кластера зависит от времени и хешей: сверяй смысл, а не побуквенно. Хеши подов, даты и номера ревизий у тебя будут свои.

### Задание 1. Установка Helm и первый чарт

**Цель:** поставить Helm с проверкой контрольной суммы и увидеть, что генерирует `helm create`.

**Предскажи:** что покажет `sha256sum -c`, если архив скачался обрезанным?

<details markdown="1">
<summary>Ответ</summary>

`FAILED` и код возврата 1: сумма не совпадёт. Ставить такой файл нельзя.

</details>

**Разбор команд перед запуском:**

- `curl -fsSLO URL` скачивает файл (флаги: `-f` падать при ошибке HTTP, `-s` тихо, `-S` но показывать ошибки, `-L` идти по перенаправлениям, `-O` сохранить под именем из URL). Так же ты скачивал файлы в уроке 1.6.
- `sha256sum -c файл` читает из файла строку «контрольная сумма и имя», считает сумму у настоящего файла и сравнивает. **Контрольная сумма** (checksum) это «отпечаток» файла: если изменился хоть один байт, отпечаток другой. Так мы убеждаемся, что архив скачан целиком и не подменён.
- `tar -xzf` распаковывает архив (`x` извлечь, `z` он сжат gzip, `f` файл).
- `sudo install linux-amd64/helm /usr/local/bin/helm` копирует программу в каталог, где система ищет команды, и ставит право на запуск.

**Шаги:**

1. Скачай релиз Helm v4.3.0 и проверь SHA256 (для ARM замени `amd64` на `arm64`):

   ```bash
   cd /tmp
   curl -fsSLO https://get.helm.sh/helm-v4.3.0-linux-amd64.tar.gz
   curl -fsSLO https://get.helm.sh/helm-v4.3.0-linux-amd64.tar.gz.sha256sum
   sha256sum -c helm-v4.3.0-linux-amd64.tar.gz.sha256sum
   tar -xzf helm-v4.3.0-linux-amd64.tar.gz
   sudo install linux-amd64/helm /usr/local/bin/helm
   helm version --short
   cd ~/notes
   ```

   Последняя строка возвращает тебя в репозиторий: дальше все пути (`helm/notes/...`) считаются от `~/notes`.

2. Посмотри, что генерирует `helm create`. Команда создаёт заготовку чарта (`helm create имя`), `find ... | sort` печатает все файлы каталога по алфавиту:

   ```bash
   helm create /tmp/demo
   find /tmp/demo -type f | sort
   rm -rf /tmp/demo
   ```

**Что должно получиться:**

```text
helm-v4.3.0-linux-amd64.tar.gz: OK
v4.3.0+gbec5b06
```

```text
/tmp/demo/.helmignore
/tmp/demo/Chart.yaml
/tmp/demo/templates/NOTES.txt
/tmp/demo/templates/_helpers.tpl
/tmp/demo/templates/deployment.yaml
/tmp/demo/templates/hpa.yaml
/tmp/demo/templates/httproute.yaml
/tmp/demo/templates/ingress.yaml
/tmp/demo/templates/service.yaml
/tmp/demo/templates/serviceaccount.yaml
/tmp/demo/templates/tests/test-connection.yaml
/tmp/demo/values.yaml
```

**Как читать вывод:** `OK` после имени архива значит, что отпечаток совпал. Строка `v4.3.0+gbec5b06` это версия Helm, а часть после `+` хеш сборки. Полный `helm version` без `--short` печатает структуру `version.BuildInfo{...}`. Если ты на ARM (Mac на Apple Silicon с Linux в ВМ), качай `arm64`.

**Объясни себе:**

- Зачем сверять контрольную сумму, а не запускать `curl | bash`?
- `helm create` даёт десяток файлов (`hpa.yaml`, `ingress.yaml`, `serviceaccount.yaml`), которые «Заметкам» не нужны. Мы соберём небольшой чарт по образцу: важно понимать назначение файлов и как значения превращаются в поля манифеста. Чем `helm create` полезен новичку, а чем вреден (подсказка: десяток лишних шаблонов)?

**Типичные ошибки:**

- `sha256sum: WARNING: 1 computed checksum did NOT match`: файл скачан не полностью или подменён. Скачай заново, не устанавливай.

### Задание 2. Чарт «Заметок»: Chart.yaml, values и шаблоны

**Цель:** описать приложение как чарт и убедиться, что `helm template` даёт то же, что лежало в `k8s/base/`.

**Измени по образцу.** Файлы ниже можно переносить из урока. Сейчас нужно понимать, где задаются образ, число реплик и порт, откуда шаблон берёт эти значения и что получается после `helm template`. Писать весь чарт по памяти не нужно.

Проверяй себя по этапам. Сначала создай файлы и выполни проверку из шага 9. Затем измени число реплик в `values-dev.yaml` и найди изменение в полученном Deployment: файл из `-f` перекрывает значения из основного `values.yaml`. Предскажи результат до запуска.

Небольшую правку шаблона сделай сам: добавь свою аннотацию в `metadata.annotations` Deployment. Проверь её полным рендером `helm template notes helm/notes -n notes -f helm/notes/values-dev.yaml`, без фильтра `grep` из шага 9: фильтр скрывает аннотации.

**Предскажи:** что произойдёт с релизом, если ты не задашь `image.tag`, и что хочется от чарта в этом случае?

<details markdown="1">
<summary>Ответ</summary>

Разумное поведение: взять `appVersion` из `Chart.yaml` (0.4.1). Так тег образа по умолчанию совпадает с версией приложения, а `latest` не появляется нигде.

</details>

**Шаги:**

1. Создай `helm/notes/Chart.yaml`:

   ```yaml
   apiVersion: v2
   name: notes
   description: Приложение Заметки (без БД, Gateway и секретов)
   type: application
   version: 0.1.0
   appVersion: "0.4.1"
   ```

2. Создай `helm/notes/values.yaml`. Пользователя GitHub подставь свой вместо `CHANGE_ME`:

   ```yaml
   replicaCount: 3

   image:
     repository: ghcr.io/CHANGE_ME/notes
     tag: ""            # пусто: берётся appVersion из Chart.yaml
     pullPolicy: IfNotPresent

   # Готовый Secret с ключом DATABASE_URL, создан вне чарта
   existingSecret: notes-db

   config:
     STORE: postgres
     HOST: "0.0.0.0"
     PORT: "8080"
     LOG_LEVEL: info
     APP_VERSION: "0.4.1"

   resources:
     requests:
       cpu: 50m
       memory: 64Mi
     limits:
       cpu: 200m
       memory: 128Mi

   gateway:
     name: notes-gw
     host: notes.lab
   ```

3. Создай `helm/notes/values-dev.yaml`:

   ```yaml
   replicaCount: 2
   config:
     LOG_LEVEL: debug
   ```

4. Создай `helm/notes/templates/_helpers.tpl`:

   ```yaml
   {{- define "notes.labels" -}}
   app.kubernetes.io/name: notes
   app.kubernetes.io/instance: {{ .Release.Name }}
   app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
   app.kubernetes.io/managed-by: {{ .Release.Service }}
   helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
   {{- end }}

   {{- define "notes.selectorLabels" -}}
   app.kubernetes.io/name: notes
   {{- end }}
   ```

5. Создай `helm/notes/templates/configmap.yaml`:

   ```yaml
   apiVersion: v1
   kind: ConfigMap
   metadata:
     name: {{ .Release.Name }}-config
     labels:
       {{- include "notes.labels" . | nindent 4 }}
   data:
     {{- range $k, $v := .Values.config }}
     {{ $k }}: {{ $v | quote }}
     {{- end }}
   ```

6. Создай `helm/notes/templates/deployment.yaml`. Селектор оставляем как в уроке 5.3 (`app.kubernetes.io/name: notes`), иначе Service перестанет находить Pod'ы:

   ```yaml
   apiVersion: apps/v1
   kind: Deployment
   metadata:
     name: {{ .Release.Name }}
     labels:
       {{- include "notes.labels" . | nindent 4 }}
   spec:
     replicas: {{ .Values.replicaCount }}
     strategy:
       type: RollingUpdate
       rollingUpdate:
         maxSurge: 1
         maxUnavailable: 0
     selector:
       matchLabels:
         {{- include "notes.selectorLabels" . | nindent 6 }}
     template:
       metadata:
         labels:
           {{- include "notes.labels" . | nindent 8 }}
         annotations:
           # при смене конфига меняется хеш, и Pod'ы перезапускаются
           checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
       spec:
         containers:
           - name: notes
             image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
             imagePullPolicy: {{ .Values.image.pullPolicy }}
             ports:
               - name: http
                 containerPort: 8080
             envFrom:
               - configMapRef:
                   name: {{ .Release.Name }}-config
             # из Secret только один ключ, как в уроке 5.6
             env:
               - name: DATABASE_URL
                 valueFrom:
                   secretKeyRef:
                     name: {{ required "нужен existingSecret" .Values.existingSecret }}
                     key: DATABASE_URL
             startupProbe: { httpGet: { path: /healthz, port: http }, periodSeconds: 2, failureThreshold: 30 }
             livenessProbe: { httpGet: { path: /healthz, port: http }, periodSeconds: 10 }
             readinessProbe: { httpGet: { path: /readyz, port: http }, periodSeconds: 5 }
             lifecycle:
               preStop: { exec: { command: ["sleep", "5"] } }
             resources:
               {{- toYaml .Values.resources | nindent 12 }}
   ```

7. Создай `helm/notes/templates/service.yaml`:

   ```yaml
   apiVersion: v1
   kind: Service
   metadata:
     name: {{ .Release.Name }}
     labels:
       {{- include "notes.labels" . | nindent 4 }}
   spec:
     type: ClusterIP
     selector:
       {{- include "notes.selectorLabels" . | nindent 4 }}
     ports:
       - name: http
         port: 8080
         targetPort: http
   ```

8. Создай `helm/notes/templates/httproute.yaml`:

   ```yaml
   apiVersion: gateway.networking.k8s.io/v1
   kind: HTTPRoute
   metadata:
     name: {{ .Release.Name }}
     labels:
       {{- include "notes.labels" . | nindent 4 }}
   spec:
     parentRefs:
       - name: {{ .Values.gateway.name }}
     hostnames:
       - {{ required "нужен gateway.host" .Values.gateway.host | quote }}
     rules:
       - backendRefs:
           - name: {{ .Release.Name }}
             port: 8080
   ```

   Что здесь важно (всё, кроме двух пунктов, разобрано в теории):

   - `checksum/config` это аннотация пода. Значение это хеш (`sha256sum`) готового ConfigMap. Изменился конфиг, хеш другой, шаблон пода другой, и Kubernetes сам перезапускает поды. Без неё поды, прочитавшие переменные при старте, остались бы со старым конфигом.
   - `$.Template.BasePath` даёт путь к каталогу `templates` (символ `$` это корневой контекст: внутри `range` и `with` точка меняется, а `$` нет), и `include (print ...)` рендерит соседний шаблон, чтобы посчитать его хеш.
   - Селектор Deployment (`selectorLabels`) содержит только `name: notes`. Метки в `labels` меняются от релиза к релизу (версия, имя релиза), а селектор у существующего Deployment менять нельзя, иначе `helm upgrade` упадёт с ошибкой про неизменяемое поле `selector`.

9. Проверь чарт и отрисуй его. Разбор: `helm lint helm/notes` проверяет чарт статически; в `helm template notes helm/notes -n notes -f ...` первое `notes` это имя релиза, второе путь к чарту, `-n` namespace, `-f` файл значений; `grep -E '^kind|replicas:|image:|LOG_LEVEL'` оставляет только строки с этими словами (`-E` расширенные регулярки, `^` начало строки, `|` «или»):

   ```bash
   helm lint helm/notes
   helm template notes helm/notes -n notes -f helm/notes/values-dev.yaml | grep -E '^kind|replicas:|image:|LOG_LEVEL'
   ```

**Что должно получиться:**

```text
==> Linting helm/notes
[INFO] Chart.yaml: icon is recommended

1 chart(s) linted, 0 chart(s) failed
kind: ConfigMap
  LOG_LEVEL: "debug"
kind: Service
kind: Deployment
  replicas: 2
          image: "ghcr.io/CHANGE_ME/notes:0.4.1"
kind: HTTPRoute
```

**Как читать вывод:** первые три строки это итог `helm lint`: `icon is recommended` лишь совет (иконка чарта для каталогов), не ошибка; важна последняя строка `0 chart(s) failed`. Дальше идут только те строки `helm template`, которые пропустил `grep`. Helm выводит объекты в своём порядке (ConfigMap и Service раньше Deployment), не в порядке файлов. `LOG_LEVEL: "debug"` пришёл из `values-dev.yaml`, `replicas: 2` тоже, а тег `0.4.1` взят из `appVersion`, потому что `image.tag` пуст. Значение `CHANGE_ME` в образе ты заменил своим именем в шаге 2, у тебя будет оно.

**Объясни себе:**

- Почему селектор Deployment вынесен в отдельный хелпер без `instance` и версии?
- Что делает `checksum/config` и почему в нём `include` того же ConfigMap?

**Типичные ошибки:**

- `Error: notes/templates/deployment.yaml:27:28` и дальше строки `executing "notes/templates/deployment.yaml" at <.Values.image.repository>:` и `nil pointer evaluating interface {}.repository`: пропал целый блок (здесь `image`), а шаблон берёт у него вложенный ключ. Сверь `values.yaml`, имена чувствительны к регистру. Если пропал одиночный верхнеуровневый ключ (например `replicaCount`), ошибки не будет: Helm молча подставит пустое значение (`replicas:` без числа). Для обязательных значений используй `required`.
- `Error: parse error at (notes/templates/deployment.yaml:5): unexpected "}" in operand`: в шаблоне лишняя или потерянная скобка `}}`.
- `Error: YAML parse error on notes/templates/deployment.yaml: error converting YAML to JSON: yaml: line 12: did not find expected key`: сдвиг после `nindent` неверный, сравни число пробелов с уровнем вложенности.

### Задание 3. Переезд на Helm и обновление

**Цель:** заменить ручные манифесты релизом, затем обновить значения и посмотреть, как Pod'ы перезапускаются по хешу конфига.

**Предскажи:** что скажет Helm, если запустить `helm install` при живых объектах Deployment `notes` из `kubectl apply`?

<details markdown="1">
<summary>Ответ</summary>

Откажется: `invalid ownership metadata`. Helm не берёт под контроль чужие объекты без меток и аннотаций владения. Есть два пути: усыновить (добавить метки и аннотации руками) или удалить старые и поставить релиз. Мы выбираем второе: это учебный кластер, и короткий простой допустим. На проде так не делают, там усыновляют или ставят релиз под другим именем и переключают трафик.

</details>

**Разбор команд:** `kubectl delete -f файл` удаляет объекты, описанные в файле; `git rm` удаляет файл и сразу готовит это удаление для коммита. `--timeout 3m` ограничивает ожидание, `--rollback-on-failure` при неудаче сам откатывает релиз. `kubectl get pods -w` (`-w` от watch) не завершается, а печатает изменения по мере появления.

**Шаги:**

1. Удали app-манифесты и убери их из репозитория (Secret, Gateway и Postgres не трогаем):

   ```bash
   kubectl -n notes delete -f k8s/base/10-deployment.yaml -f k8s/base/20-service.yaml \
     -f k8s/base/32-httproute.yaml -f k8s/base/50-configmap.yaml
   git rm k8s/base/10-deployment.yaml k8s/base/20-service.yaml \
     k8s/base/32-httproute.yaml k8s/base/50-configmap.yaml
   ```

2. Чарт просит образ `ghcr.io/<github-user>/notes:0.4.1`, а в узлах kind лежит только `notes:0.4.1` из урока 5.7. Дай образу второе имя и загрузи его в узлы (имя обязано совпасть с `image`, [урок 5.2](02-pods-deployments.md)):

   ```bash
   docker tag notes:0.4.1 ghcr.io/<github-user>/notes:0.4.1
   kind load docker-image ghcr.io/<github-user>/notes:0.4.1 --name notes
   ```

   Теперь установи релиз и дождись готовности. `--rollback-on-failure` откатит установку при неудаче (в Helm 3 и старых статьях этот флаг называется `--atomic`):

   ```bash
   helm upgrade --install notes helm/notes -n notes -f helm/notes/values-dev.yaml --rollback-on-failure --timeout 3m
   helm list -n notes
   kubectl -n notes get deploy,svc,httproute
   ```

3. Поменяй уровень логов через `--set` и снова обнови релиз. Следи за Pod'ами в соседнем терминале (`kubectl -n notes get pods -w`):

   ```bash
   helm upgrade notes helm/notes -n notes -f helm/notes/values-dev.yaml --set config.LOG_LEVEL=warning --rollback-on-failure
   helm history notes -n notes
   helm get values notes -n notes
   ```

**Что должно получиться** (формат примерный: на кластере вывод не прогонялся, даты и хеши у тебя будут свои):

```text
NAME    NAMESPACE  REVISION  STATUS    CHART        APP VERSION
notes   notes      1         deployed  notes-0.1.0  0.4.1
```

```text
REVISION  UPDATED                   STATUS      CHART        APP VERSION  DESCRIPTION
1         Tue Sep 29 10:15:02 2026  superseded  notes-0.1.0  0.4.1        Install complete
2         Tue Sep 29 10:17:40 2026  deployed    notes-0.1.0  0.4.1        Upgrade complete
```

```text
USER-SUPPLIED VALUES:
config:
  LOG_LEVEL: warning
replicaCount: 2
```

Во втором терминале видно, как старые Pod'ы заменяются новыми по одному: `maxUnavailable: 0`.

**Как читать вывод:** в `helm list` колонка `REVISION` растёт с каждым обновлением, `STATUS deployed` значит «текущая ревизия применена». В `helm history` предыдущая ревизия стала `superseded` («заменена»). Колонка `UPDATED` у тебя будет с твоим временем (в `helm list` она тоже есть, мы её здесь опустили для краткости). `helm get values` показывает **только то, что ты передал**: `replicaCount: 2` из файла и `LOG_LEVEL: warning` из `--set`, но не умолчания из `values.yaml`. Чтобы увидеть всё, добавь `--all`.

**Объясни себе:**

- Почему во второй ревизии Pod'ы пересоздались, хотя образ не менялся?
- Чем `--set` опасен для воспроизводимости по сравнению с файлом значений?

**Типичные ошибки:**

- `Error: INSTALLATION FAILED: unable to continue with install: Deployment "notes" in namespace "notes" exists and cannot be imported into the current release: invalid ownership metadata; label validation error: missing key "app.kubernetes.io/managed-by": must be set to "Helm"; ...` (дальше идут ещё аннотации `meta.helm.sh/...`): старые объекты не удалены. Удали их (шаг 1) или усынови.
- `Error: UPGRADE FAILED: release notes failed, and has been rolled back due to rollback-on-failure being set: resource Deployment/notes/notes not ready ...` (в конце будет `context deadline exceeded`): Pod'ы не стали готовыми за 3 минуты. `--rollback-on-failure` откатит сам, причину ищи в `kubectl -n notes describe pod` (обычно неверный образ или пустой Secret).
- `Error: INSTALLATION FAILED: unable to build kubernetes objects from release manifest: resource mapping not found for name: "notes" namespace: "notes" from "": no matches for kind "HTTPRoute" in version "gateway.networking.k8s.io/v1"` и строка `ensure CRDs are installed first`: не установлены CRD Gateway API (урок 5.4).

### Задание 4. Откат и hooks

**Цель:** намеренно выкатить плохую версию и откатиться.

**Предскажи:** если выкатить несуществующий тег образа без `--rollback-on-failure`, что покажет `helm list`: `deployed` или `failed`? Что будет с трафиком?

<details markdown="1">
<summary>Ответ</summary>

Без `--wait` Helm считает установку успешной, как только API принял объекты: статус `deployed`. Новые Pod'ы будут в `ImagePullBackOff`, но благодаря `maxUnavailable: 0` и readiness-пробе старые продолжат обслуживать трафик. Это ещё одна причина писать `--rollback-on-failure` или `--wait` в CI: иначе статус релиза лжёт.

</details>

**Разбор команд:** `--set image.tag=9.9.9` задаёт тег, которого нет в реестре; `curl -sk` тихо (`-s`) обращается к https, не проверяя сертификат (`-k`, у нас самоподписанный). `helm rollback notes 2 -n notes --wait` возвращает манифест ревизии 2 и ждёт готовности.

**Шаги:**

1. Выкати несуществующий тег:

   ```bash
   helm upgrade notes helm/notes -n notes -f helm/notes/values-dev.yaml --set image.tag=9.9.9
   kubectl -n notes get pods -l app.kubernetes.io/name=notes
   curl -sk -o /dev/null -w '%{http_code}\n' https://notes.lab/healthz
   ```

   Для `curl` нужна запись `notes.lab` в `/etc/hosts`, её настраивали в [уроке 5.4](04-ingress-gateway.md). Новый под появится не мгновенно: сначала `ContainerCreating`, потом `ErrImagePull`. Подожди 20-30 секунд и повтори `get pods` (или добавь `-w`), пока не увидишь `ImagePullBackOff`.

2. Откатись на прошлую ревизию и посмотри историю:

   ```bash
   helm history notes -n notes
   helm rollback notes 2 -n notes --wait
   helm history notes -n notes
   ```

**Что должно получиться** (формат примерный: на кластере вывод не прогонялся, хеши в именах подов у тебя будут свои):

```text
NAME                     READY   STATUS             RESTARTS   AGE
notes-6d9c7b8f54-x2k7p   0/1     ImagePullBackOff   0          20s
notes-7f5c9d6b48-abcde   1/1     Running            0          3m
notes-7f5c9d6b48-fghij   1/1     Running            0          3m
```

```text
REVISION  UPDATED                   STATUS      CHART        APP VERSION  DESCRIPTION
1         Tue Sep 29 10:15:02 2026  superseded  notes-0.1.0  0.4.1        Install complete
2         Tue Sep 29 10:17:40 2026  superseded  notes-0.1.0  0.4.1        Upgrade complete
3         Tue Sep 29 10:21:05 2026  superseded  notes-0.1.0  0.4.1        Upgrade complete
4         Tue Sep 29 10:22:31 2026  deployed    notes-0.1.0  0.4.1        Rollback to 2
```

Это вывод второго `helm history`, после отката. А `curl` на шаге 1 печатает код ответа:

```text
200
```

Код 200 значит, что старые Pod'ы живы и отвечают. Ключи `-o /dev/null` выбрасывают тело ответа, `-w '%{http_code}\n'` печатает только код.

**Как читать вывод:** у нового пода `ImagePullBackOff`: Kubernetes не смог скачать образ и повторяет попытки с нарастающими паузами. Два старых пода `Running`: пока новый не станет Ready, старые не удаляются (`maxUnavailable: 0`). Ревизия 3 в истории не помечена как плохая, она просто `superseded`, а `deployed` теперь ревизия 4 с описанием `Rollback to 2`.

**Объясни себе:**

- Почему откат создал ревизию 4, а не вернул счётчик на 2?
- Зачем `--rollback-on-failure` в CI, если есть ручной `rollback`?

**Типичные ошибки:**

- `Error: release has no 99 version` (для `helm rollback notes 99`): указан номер ревизии, которой нет в `helm history`.

### Задание 5. Шаг проекта: чарт в репозитории

**Цель:** зафиксировать чарт 0.1.0 в git и проверить, что платформенные манифесты остались в `k8s/base/`.

**Предскажи:** какие файлы остались в `k8s/base/` и почему `helm uninstall notes` не удалит Postgres?

<details markdown="1">
<summary>Ответ</summary>

Остались `00-namespace`, `30-envoyproxy`, `31-gateway`, `40-postgres`, `60-pg-backup-cronjob` (плюс `70-netpol...` появится позже). Postgres не входит в релиз: `helm uninstall` удаляет только объекты, которые Helm сам создал и записал в манифест релиза.

</details>

**Шаги:**

1. Поставь `kubeconform` (отдельная небольшая программа, в Helm она не входит). Скачиваем архив и файл контрольных сумм релиза v0.8.0, `grep linux-amd64` оставляет из файла только строку нашего архива, `sha256sum -c -` проверяет её (`-` значит «читай строки из потока»), дальше распаковка и установка, как с Helm в задании 1 (для ARM замени `amd64` на `arm64`; на macOS проще `brew install kubeconform`):

   ```bash
   cd /tmp
   curl -fsSLO https://github.com/yannh/kubeconform/releases/download/v0.8.0/kubeconform-linux-amd64.tar.gz
   curl -fsSLO https://github.com/yannh/kubeconform/releases/download/v0.8.0/CHECKSUMS
   grep linux-amd64 CHECKSUMS | sha256sum -c -
   tar -xzf kubeconform-linux-amd64.tar.gz
   sudo install kubeconform /usr/local/bin/
   kubeconform -v
   cd ~/notes
   ```

   Ожидаемо: строка `kubeconform-linux-amd64.tar.gz: OK` и версия `v0.8.0`.

2. Проверь чарт на схему Kubernetes. `kubeconform` сверяет YAML со схемами объектов Kubernetes (`-strict` ругается на лишние поля, `-summary` печатает итог, `-ignore-missing-schemas` пропускает объекты, схемы которых он не знает); читает он из stdin, поэтому вывод `helm template` передаётся через `|`:

   ```bash
   helm template notes helm/notes -n notes | kubeconform -strict -ignore-missing-schemas -summary
   ```

3. Проверь состав `k8s/base/`, убедись, что в чарте нет секретов, и только потом зафиксируй всё в git. Порядок важен: секрет, попавший в коммит, остаётся в истории, и убрать его можно только переписыванием истории.

   ```bash
   ls k8s/base/
   grep -rniE "password|postgres(ql)?://" helm/notes || echo "секретов в чарте нет"
   git add helm/notes k8s/base && git commit -m "helm: чарт notes 0.1.0, приложение переехало из k8s/base"
   ```

   Команда ищет слово `password` и адреса вида `postgresql://`, то есть настоящие значения. Имя ключа `DATABASE_URL` в чарте есть (это ссылка на Secret), поэтому по нему не ищем: оно не означает утечку. Такой `grep` ловит только очевидное. Настоящую защиту ставят автоматически: `gitleaks` или pre-commit-хук, которые не дают закоммитить секрет.

**Что должно получиться:**

```text
kubeconform-linux-amd64.tar.gz: OK
v0.8.0
```

```text
Summary: 4 resources found parsing stdin - Valid: 3, Invalid: 0, Errors: 0, Skipped: 1
```

```text
00-namespace.yaml
30-envoyproxy.yaml
31-gateway.yaml
40-postgres.yaml
60-pg-backup-cronjob.yaml
```

```text
секретов в чарте нет
```

**Как читать вывод:** `Valid: 3` это ConfigMap, Service и Deployment; `Skipped: 1` это HTTPRoute, у kubeconform нет схемы для CRD (расширения Kubernetes, поэтому `-ignore-missing-schemas`). Если бы в шаблоне были лишние поля, появилась бы строка вроде `Deployment notes is invalid: ... additional properties 'limits', 'requests' not allowed` (этот текст получен на настоящем прогоне с неверным `nindent`).

**Объясни себе:**

- Почему `helm lint` прошёл бы и с неверной `apiVersion`, а kubeconform нет?
- Почему Secret `notes-db` вне чарта и как чарт узнаёт его имя?

**Типичные ошибки:**

- `Error: validation: chart.metadata.version is required` (`helm lint` добавит `[ERROR] Chart.yaml: version is required`): в `Chart.yaml` нет `version`, сверь с заданием 2.

### Задание 6. Чужой чарт: версия, значения, откат

**Цель:** поставить готовый чарт из репозитория так, как это делают на работе: с закреплённой версией, своими значениями и откатом. Берём учебный чарт `podinfo` (маленькое веб-приложение, его часто используют для проверок), в namespace `podinfo-demo`, чтобы не задеть «Заметки».

**Предскажи:** что случится, если поставить чужой чарт без `--version`?

<details markdown="1">
<summary>Ответ</summary>

Helm возьмёт самую свежую версию из репозитория. Сегодня она одна, через месяц другая, и тот же скрипт поставит уже другое. Поэтому в CI и в рабочих командах версию чарта закрепляют.

</details>

**Разбор команд:** `helm repo add имя URL` запоминает адрес репозитория чартов, `helm repo update` скачивает его свежий список. `helm search repo ... --versions` показывает доступные версии чарта. `helm show values` печатает значения по умолчанию, то есть «какие пропуски можно заполнить». `helm get values` показывает то, что передал ты, а `helm get manifest` готовый YAML, который Helm отправил в кластер.

**Шаги:**

1. Добавь репозиторий и посмотри версии и значения:

   ```bash
   helm repo add podinfo https://stefanprodan.github.io/podinfo
   helm repo update
   helm search repo podinfo/podinfo --versions | head -5
   helm show values podinfo/podinfo | head -30
   ```

2. Сохрани два своих значения в файл и поставь чарт, закрепив версию (подставь версию из `search`, `6.7.1` взята как пример):

   ```bash
   printf 'replicaCount: 2\nui:\n  message: "привет из чужого чарта"\n' > /tmp/podinfo-values.yaml
   helm install podinfo podinfo/podinfo --version 6.7.1 -n podinfo-demo --create-namespace -f /tmp/podinfo-values.yaml --wait --timeout 3m
   helm get values podinfo -n podinfo-demo
   helm get manifest podinfo -n podinfo-demo | grep -E '^kind|replicas:|PODINFO_UI_MESSAGE'
   ```

3. Обнови значение разовым `--set`, откатись на ревизию 1 и убери за собой:

   ```bash
   helm upgrade podinfo podinfo/podinfo --version 6.7.1 -n podinfo-demo -f /tmp/podinfo-values.yaml --set replicaCount=3 --wait
   helm history podinfo -n podinfo-demo
   helm rollback podinfo 1 -n podinfo-demo --wait
   helm uninstall podinfo -n podinfo-demo
   kubectl delete namespace podinfo-demo
   rm /tmp/podinfo-values.yaml
   ```

**Что должно получиться** (формат примерный: на кластере вывод не прогонялся, версии и даты у тебя будут свои):

```text
USER-SUPPLIED VALUES:
replicaCount: 2
ui:
  message: привет из чужого чарта
```

```text
REVISION  STATUS      CHART          DESCRIPTION
1         superseded  podinfo-6.7.1  Install complete
2         deployed    podinfo-6.7.1  Upgrade complete
```

**Как читать вывод:** `USER-SUPPLIED VALUES` содержит только твои два значения, остальное берётся из умолчаний чарта (`helm show values`). Откат на ревизию 1 вернёт `replicaCount: 2` и создаст ревизию 3, как в задании 4.

**Объясни себе:**

- Зачем закреплять `--version`, если чарт «и так тот же»?
- Чем `helm get values` отличается от `helm get manifest` и когда нужен второй?

**Типичные ошибки:**

- `Error: INSTALLATION FAILED: chart "podinfo" matching 6.7.1 not found in podinfo index`: такой версии нет, выбери из `helm search repo podinfo/podinfo --versions`.
- `Error: no repository definition for podinfo`: не выполнен `helm repo add`.

> Нейросеть может предложить флаг Helm, которого нет в твоей версии. Сверь любой флаг с helm upgrade --help и прогони helm template и kubeconform до установки.
{: .ai}

## Сломай и почини

Скрипт ломает чарт в `~/notes/helm/notes`, кластер не трогает. Скачай его, сверь контрольную сумму (как с Helm в задании 1) и запусти с номером сценария 1, 2 или 3. Запускай без `sudo`. Сумма защищает только от обрыва загрузки, но не от подмены файла в репозитории: на работе чужие скрипты сначала читают и только потом запускают. Здесь скрипт короткий, его можно прочесть сразу, но интереснее сначала найти причину сам, а прочесть после решения: так видно, как именно сделана поломка.

```bash
curl -fsSL -o /tmp/break-5.9.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.9/break.sh
echo "730cb7b37698ab42fe65d8e9cb5a5bb7342f25a6092f30f2046f047ef84c30b5  /tmp/break-5.9.sh" | sha256sum -c -
bash /tmp/break-5.9.sh 1
```

Перед первой правкой скрипт сохраняет копии файлов в `~/.cache/break-5.9`, а `bash /tmp/break-5.9.sh fix` возвращает чарт в исходное состояние (безопасно запускать повторно).

### Симптом

Ты запускаешь `helm template notes helm/notes` (или `helm install`), и Helm возвращает ошибку вместо YAML. Записывай точный текст: он и есть первая подсказка. Сценарии дают три разные ошибки.

### Гипотезы

Шаблон обращается к ключу, которого нет в values; YAML после подстановки сломан отступами; обязательное значение пустое; релиз с таким именем уже есть.

### Проверки

```bash
helm lint helm/notes                                # ловит часть ошибок статически
helm template notes helm/notes --debug | tail -30   # --debug печатает результат даже при неверном YAML
helm list -A                                        # релизы всех namespace, в том числе failed и pending
```

В ошибке читай три вещи: файл шаблона (`notes/templates/deployment.yaml`), строку и столбец (`27:28`), выражение в угловых скобках (`<.Values.image.repository>`).

### Исправление

<details markdown="1">
<summary>Разбор всех сценариев</summary>

1. Из `values.yaml` пропал блок `image`. Ошибка:

   ```text
   Error: notes/templates/deployment.yaml:27:28
     executing "notes/templates/deployment.yaml" at <.Values.image.repository>:
       nil pointer evaluating interface {}.repository
   ```

   Шаблон просит `.Values.image.repository`, а ключа `image` нет: Helm не может взять поле у «ничего» (nil pointer). Верни блок `image` в `values.yaml` (или запусти `fix`). Значения, без которых чарт работать не должен, защищай через `required`.

2. Вместо `nindent 12` стоит `indent 12`, и перед блоком `resources` нет перевода строки. Ошибка:

   ```text
   Error: YAML parse error on notes/templates/deployment.yaml: error converting YAML to JSON: yaml: line 56: did not find expected key
   ```

   Номер строки относится к **готовому** YAML, а не к шаблону. Найди место через `helm template --debug`: блок `requests` склеился со строкой `resources:`. Верни `{{- toYaml .Values.resources | nindent 12 }}`.

3. В `values.yaml` пустой `gateway.host`. Ошибка:

   ```text
   Error: execution error at (notes/templates/httproute.yaml:11:9): нужен gateway.host
   ```

   Это сообщение из твоего же `required`: так и задумано, рендер остановился до обращения к кластеру. Задай `gateway.host` в `values.yaml` или через `--set gateway.host=notes.lab`.

Отдельный частый случай без скрипта: `Error: INSTALLATION FAILED: cannot reuse a name that is still in use`. Релиз `notes` уже существует, в том числе в статусе `failed`. Смотри `helm list -A`, затем либо `helm upgrade --install`, либо `helm uninstall notes -n notes`.

Общий приём: `helm lint`, затем `helm template --debug`, `kubeconform`, и только потом `install`.

</details>

## ИИ в помощь

Нейросеть хорошо объясняет шаблоны Helm и находит опечатки в них, но не видит твой кластер и может выдумать флаги или поля. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** разобрать шаблон, который отрендерился странно.

```text
Я учу Helm. Вот кусок шаблона и вывод helm template:
<вставь шаблон и вывод без паролей>
Объясни, откуда взялся каждый отступ и каждое значение, и где вероятная ошибка в nindent или в путях values.
```
{: .wrap}

**Проверь ответ:** запусти `helm template` с правкой и сверь отступы с теорией про `nindent`, а потом прогони вывод через `kubeconform`. Типичная ошибка: нейросеть советует число для `nindent` «на глаз», не посчитав глубину.

**Задача:** разобраться с приоритетом значений.

```text
Вот values.yaml, values-dev.yaml и команда helm template с флагами -f и --set:
<вставь файлы и команду без паролей>
Посчитай итоговое значение каждого ключа и скажи, какой слой победил.
```
{: .wrap}

**Проверь ответ:** выведи итог командой `helm template` или `helm get values --all` и сравни с ответом. Типичная ошибка: нейросеть забывает, что значения в списках заменяются целиком, а не склеиваются.

**Задача:** объяснить ошибку установки.

```text
helm upgrade --install вернул ошибку: <вставь текст ошибки>.
Объясни простыми словами, что это значит, и дай три проверки от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** проверь каждый предложенный флаг в `helm upgrade --help`, а ошибку найди в разделе «Сломай и почини». Типичная ошибка: нейросеть советует `--force` или ручное удаление объектов, не спросив, что в них хранится.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Манифест (manifest) | YAML-файл с описанием объекта Kubernetes |
| Helm | Программа на твоей машине: подставляет значения в шаблоны и ставит результат в кластер с историей |
| Чарт (chart) | Каталог с шаблонами манифестов, значениями по умолчанию и паспортом `Chart.yaml` |
| Values (значения) | Настройки, которые подставляются в пропуски шаблонов: `values.yaml`, `-f`, `--set` |
| Шаблон (template) | Манифест с пропусками `{{ ... }}` на языке Go-шаблонов |
| Рендер (render) | Подстановка значений в шаблоны, результат обычный YAML |
| Релиз (release) | Установленный в кластер экземпляр чарта под именем |
| Ревизия (revision) | Номер версии релиза; каждое обновление и откат создают новую |
| Хелпер (`_helpers.tpl`) | Именованный кусок шаблона, который вызывают через `include` |
| `nindent` | Функция: перевод строки и сдвиг каждой строки на N пробелов |
| `required` | Функция: останавливает рендер с сообщением, если значение пусто |
| Идемпотентность | Повторный запуск даёт тот же результат: `upgrade --install` |
| Хук (hook) | Объект с аннотацией `helm.sh/hook`, запускается до или после операции |
| `appVersion` и `version` | Версия приложения и версия самого чарта |
| Контрольная сумма (checksum) | «Отпечаток» файла: меняется при любом изменении содержимого |
| OCI-реестр | Хранилище чартов и образов с адресом `oci://...` |
| Реестр (registry) | Склад с адресом, где лежат упакованные чарты или образы |
| `helm lint` и `helm template` | Проверка чарта без кластера и печать готового YAML до установки |
| Оператор (operator) | Программа в кластере, которая сама ухаживает за сложной системой, например базой |
| Откат (rollback) | Возврат к прошлой рабочей версии |
| Тег образа (image tag) | Метка версии образа, например `0.4.1` |
| `helm diff` | Плагин: показывает разницу между релизом в кластере и тем, что будет после `upgrade` |
| `values.schema.json` | Файл чарта: описывает, какие значения бывают и каких типов, Helm проверяет по нему values |
| `crds/` | Каталог чарта с CRD: ставятся только при первой установке, при `upgrade` не обновляются |
| Subchart (зависимость) | Чарт, от которого зависит другой чарт; описан в `dependencies` в `Chart.yaml` |

{% endraw %}

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

{% raw %}

## Проверено на версиях

Проверено запуском на Mac (без кластера):

- Helm v4.3.0: `helm lint`, `helm template` (в том числе `--debug` и сообщения об ошибках сценариев 1, 2, 3), `helm create`; флаги `--rollback-on-failure`, `--wait`, `--dry-run=server`, `--history-max`, `--reuse-values`, `--reset-then-reuse-values`, `--server-side`, `--take-ownership`, `--force-replace` сверены по `helm upgrade --help` и `helm install --help`, `--atomic` в этой версии выдаёт предупреждение об устаревании; `helm plugin install` по умолчанию проверяет подпись (`--verify`). Строка `v4.3.0+gbec5b06` получена запуском `helm version --short` и совпадает с коммитом тега v4.3.0.
- kubeconform v0.8.0: `helm template ... | kubeconform -strict -ignore-missing-schemas -summary`.
- Скрипт `break.sh`: `shellcheck` без замечаний, сценарии 1, 2, 3 и `fix` (по два запуска подряд) прогнаны на копии чарта.

Не прогонялось (кластер не запускался): `helm install`, `upgrade`, `rollback`, `history`, `list`, `get values`, `repo add` и установка `podinfo` из задания 6, `kubectl` из практики и их вывод, скачивание и установка Helm. У таких блоков вывода стоит пометка «формат примерный»: формат взят из документации Helm. Версии kind v0.33.0, kubectl 1.37.1, Gateway API v1.6.1, Envoy Gateway v1.9.2, образ приложения 0.4.1 взяты из прежних уроков темы и не перепроверялись.

## Итог урока: ты умеешь

- [ ] умею объяснить, чем чарт, значения, релиз и ревизия отличаются друг от друга
- [ ] умею установить Helm с проверкой SHA256 и узнать его версию
- [ ] умею описать приложение как чарт: `Chart.yaml`, `values.yaml`, шаблоны, хелперы
- [ ] умею читать `{{ .Values... }}`, `default`, `required`, `range`, `toYaml | nindent` и посчитать нужный отступ
- [ ] умею отличить `lint`, `template --debug`, `kubeconform` и `install`, и проверить чарт до кластера
- [ ] умею ставить и обновлять релиз командой `upgrade --install --rollback-on-failure`
- [ ] умею смотреть `history`, `get values` и откатываться через `rollback`
- [ ] умею поставить чужой чарт с закреплённой версией, посмотреть `show values`, `get values`, `get manifest` и откатить
- [ ] умею развести значения по окружениям через `-f` и объяснить, почему `--set` хуже
- [ ] умею объяснить, что входит в чарт, а что остаётся платформой, и почему секрет вне чарта
- [ ] умею читать ошибки `nil pointer`, `YAML parse error`, `cannot reuse a name`, `invalid ownership metadata`
- [ ] умею назвать, что ещё встретится в чужих чартах: `helm diff`, `values.schema.json`, `crds/`, `--reuse-values`, зависимости

{% endraw %}

**Дальше:** [Урок 5.10: Kustomize: окружения без шаблонов](10-kustomize.md)
