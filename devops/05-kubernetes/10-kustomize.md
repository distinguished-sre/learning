---
layout: lesson
title: "Kustomize: окружения без шаблонов"
topic: 5
lesson: "5.10"
time: "3 ч"
---

{% raw %}

## Зачем это нужно

Dev и prod почти одинаковы: манифесты те же, отличаются ресурсы, хост, расписание бэкапа. **Манифест** (manifest) это YAML-файл с описанием объекта Kubernetes. Если скопировать каталог под каждое окружение, через месяц копии разъедутся:

```text
dev/deployment.yaml:    replicas: 1
prod/deployment.yaml:   replicas: 3
test/deployment.yaml:   replicas: 2     # кто это менял и зачем?
```

По самим файлам не понять, какое отличие нужно, а какое случайное. Хочется хранить один общий файл и отдельно список отличий.

В уроке 5.9 ты решил похожую задачу через Helm: манифест превратился в шаблон с пропусками. Платформенные манифесты (Postgres, Gateway, CronJob бэкапа) превращать в шаблоны с `{{ }}` не хочется: они перестанут быть валидным YAML, который без подстановки понимает любой редактор и любая программа.

Kustomize заходит с другой стороны. Есть **общая база** (base) и тонкий **слой поверх** (overlay), в котором записаны только отличия. База остаётся обычным YAML, а чем отличаются окружения, показывает один `diff` (программа, которая сравнивает два текста и печатает только различающиеся строки).

Kustomize встроен в `kubectl`, ставить ничего не нужно. На работе он встречается постоянно: Flux и Argo CD (инструменты, которые сами применяют манифесты из git и следят, чтобы кластер им соответствовал, [урок 9.3](../09-secrets-gitops/03-gitops-flux.md)) читают именно его структуру каталогов.

Шаг проекта: платформенные манифесты `k8s/base/` получают `kustomization.yaml`, рядом появляются `k8s/overlays/dev` и `k8s/overlays/prod` с патчами ресурсов, хоста и расписания бэкапа; применяем через `kubectl apply -k`.

## Что нужно знать

- [Урок 5.2: Deployment](02-pods-deployments.md): структура манифеста, `apply`, метки (labels, бирки «ключ: значение» на объектах) и `selector` (селектор: правило-фильтр «мои поды те, у которых такая метка»), по которому Deployment находит свои поды.
- [Урок 5.5: StatefulSet и PostgreSQL](05-storage-statefulset-postgres.md): объект `postgres`, который мы будем патчить.
- [Урок 5.6: ConfigMap и Secret](06-config-secrets.md): как ConfigMap попадает в под и почему поды не перезапускаются сами при его смене.
- [Урок 5.8: CronJob](08-jobs-cronjob-daemonset.md): расписание `pg-backup` из пяти полей.
- [Урок 5.9: Helm](09-helm.md): с чем мы сравниваем Kustomize; приложение уже живёт в релизе Helm.

## Картина целиком

Kustomize хранит одну общую основу и отдельный маленький слой отличий для каждого окружения, а итог собирает на лету. Похоже на правила алертов Prometheus: набор правил один, а пороги для каждой среды лежат отдельно.

- **База** (base): общие манифесты для всех окружений.
- **Overlay** (оверлей, «наложение»): каталог с перечнем «возьми базу и поменяй вот это».
- **Патч** (patch): одна правка, например «этому объекту поставить другие ресурсы».
- **Сборка** (build): наложение правок на базу, Kustomize печатает итоговый YAML.

```mermaid
flowchart TD
    subgraph K["k8s/"]
        B["base/<br>общая основа: kustomization.yaml, 40-postgres.yaml, ..."]
        D["overlays/dev/<br>kustomization.yaml «возьми ../../base и поправь»,<br>postgres-resources.yaml (один из патчей)"]
        P["overlays/prod/<br>отличия для prod"]
    end
    D -->|"resources: ../../base"| B
    P -->|"resources: ../../base"| B
    D --> BUILD["kubectl kustomize k8s/overlays/dev<br>base + патчи dev = итоговый YAML (печатается на экран)"]
    BUILD --> APPLY["kubectl apply -k k8s/overlays/dev"] --> CL["кластер"]
```

База ничего не знает об overlay, поэтому её можно собрать и применить отдельно. Патч действует только при сборке, в памяти: файлы базы не меняются.

## Теория

### Зачем Kustomize и чем он не похож на Helm

Helm сначала пишет шаблон с пропусками, потом заполняет. Для пакета, который ставят разные люди, это оправдано. Но если манифесты твои и окружения отличаются тремя строками, шаблонизатор лишний: появляются свой язык, отступы через `nindent`, ошибки рендера. Kustomize берёт готовый YAML и накладывает на него список исправлений вроде «у объекта `postgres` заменить память на 512Mi».

Список лежит в файле `kustomization.yaml`: в `resources` записано, что брать за основу, дальше идут правки. Это не манифест Kubernetes, а задание для самого Kustomize. Минимальный вариант:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1   # версия формата этого файла
kind: Kustomization                           # тип файла: набор ресурсов и правок
resources:                                    # что взять за основу
  - deployment.yaml                           # путь к файлу, относительно этого каталога
```

Собирает его `kubectl kustomize КАТАЛОГ`, а `kubectl apply -k КАТАЛОГ` собирает и применяет (`-k` от kustomize). Даже без правок сборка полезна: она склеивает много файлов в один поток.

> **Прикинь сам:** ты запустил `kubectl kustomize k8s/base`. Что изменилось в кластере?
{: .predict}

Ничего: команда печатает YAML в **stdout** (обычный вывод программы, урок 1.2). В кластер он попадёт после `kubectl apply -k` или если ты сам передашь его в `kubectl apply -f -`.

> **Главное:** Kustomize правит готовый YAML патчами, без шаблонов; `kustomization.yaml` это файл для самого Kustomize, а не манифест Kubernetes.
{: .key}

### База и overlay: как устроены каталоги

Если отличия лежат отдельно, ты читаешь два маленьких файла, а не сравниваешь два больших каталога.

Overlay это каталог со своим `kustomization.yaml`, где в `resources` указан **путь к другому каталогу**, то есть к базе. Путь считается от каталога, где лежит этот файл. Из `k8s/overlays/dev` до базы надо подняться на два уровня: `../../base` (`..` это родительский каталог). Зависимость идёт в одну сторону: база про overlay не знает. Overlay можно сделать и поверх другого overlay, но нам хватит двух уровней.

| Команда | Что делает | Меняет кластер |
|---|---|---|
| `kubectl kustomize КАТАЛОГ` | Только собирает и печатает YAML | нет |
| `kubectl diff -k КАТАЛОГ` | Сравнивает результат сборки с живым кластером, печатает разницу | нет |
| `kubectl apply -k КАТАЛОГ` | Собирает и отправляет в кластер | да |

Перед каждым применением иди сверху вниз по таблице. Код выхода `kubectl diff`: 0, если различий нет, 1, если есть (это не ошибка), больше 1 при настоящей ошибке. На этом строят проверки в CI (автоматических проверках в git): код 1 значит, что в git лежит не то, что в кластере.

> **Прикинь сам:** в `k8s/overlays/dev/kustomization.yaml` написано `resources: [../../base]`. От чего считается этот путь?
{: .predict}

От каталога с этим `kustomization.yaml`, а не от места запуска команды: первое `..` даёт `k8s/overlays`, второе `k8s`, затем `base`. С ошибкой `no such file or directory` первым делом проверяй путь.

> **Главное:** база ничего не знает про overlay, а пути в `resources` относительные от каталога с `kustomization.yaml`; перед применением смотри `kubectl kustomize`, потом `diff -k`, потом `apply -k`.
{: .key}

### Стратегическое слияние: патч, похожий на манифест

Чтобы изменить одно поле, не копируя весь файл, в патче пишут **кусок манифеста** только с тем, что надо поменять. Это называется стратегическое слияние (strategic merge patch).

Цель Kustomize ищет по трём признакам: **вид** (`kind`), **имя** (`metadata.name`) и **namespace** (`metadata.namespace`, если он есть). Найдя объект, он сливает патч с оригиналом: поля патча заменяют или дополняют поля оригинала, остальное остаётся. Если объекта нет, сборка **падает с ошибкой**, и опечатка не превратится в молча пропущенный патч.

Списки контейнеров сливаются не по позиции, а по полю `name`. Патч `postgres-resources.yaml` для dev:

```yaml
apiVersion: apps/v1
kind: StatefulSet            # 1. вид объекта
metadata:
  name: postgres             # 2. имя
  namespace: notes           # 3. namespace: должен совпадать с базой
spec:
  template:
    spec:
      containers:
        - name: postgres     # контейнер ищется по имени
          resources:         # это поле добавляется контейнеру
            requests:
              cpu: 50m
              memory: 128Mi
            limits:
              cpu: 250m
              memory: 256Mi
```

Контейнеру `postgres` добавятся `resources`, а образ, порты и всё остальное сохранятся.

Забытый `namespace` ломает сборку так:

```text
error: no resource matches strategic merge patch "StatefulSet.v1.apps/postgres.[noNs]": no matches for Id StatefulSet.v1.apps/postgres.[noNs]; failed to find unique target for patch StatefulSet.v1.apps/postgres.[noNs]
```

`StatefulSet.v1.apps/postgres.[noNs]` это идентификатор из патча: вид, версия, группа API, имя и `[noNs]`, то есть «namespace не указан». В базе у объекта `namespace: notes`, поэтому идентификаторы не совпали.

> **Прикинь сам:** в базе Deployment `web` с контейнерами `web` и `sidecar`. Патч упоминает только `web` с новым `image`. Что с `sidecar`?
{: .predict}

Остаётся как был: слияние идёт по `name`, а в патче упомянут только `web`.

> **Главное:** патч находит объект по виду, имени и namespace, а списки сливает по `name`; если объект не найден, сборка падает.
{: .key}

### JSON-патч: точечные операции по пути

Слиянием можно и удалять. Поле убирает `null`. Элемент списка убирает `$patch: delete`, но только там, где Kustomize знает схему объекта. Для CRD (Custom Resource Definition: объекты, которые добавили в Kubernetes сторонние программы, например Gateway из урока 5.4) схемы он не знает, и в выводе просто останется строка `$patch: delete`. К тому же слияние не умеет обратиться к элементу по номеру.

Тогда берут JSON-патч (стандарт RFC 6902, поэтому его называют «JSON 6902»): список операций по точному адресу поля.

- `op`: `add` (добавить), `replace` (заменить), `remove` (удалить);
- `path`: адрес поля через слэш, элементы списка считаются с нуля: `/spec/listeners/0` это первый;
- `value`: новое значение (для `add` и `replace`).

`kind` и `name` внутри такого патча нет, поэтому цель задают ключом `target` в `kustomization.yaml`: `kind`, `name`, при необходимости `namespace` и метки.

В базе у Gateway `notes-gw` два listener'а (**listener**, «слушатель»: порт и протокол, на которых Gateway принимает соединения; урок 5.4): на 80 и на 443. Задаём каждому `hostname`. В Gateway из урока 5.4 он уже есть (`notes.lab`), поэтому подходит `op: replace` (так же задают, например, `prod.notes.lab`):

```yaml
patches:
  - target:              # к кому относится патч
      kind: Gateway
      name: notes-gw
    patch: |-            # дальше идёт текст патча (вертикальная черта: многострочная строка)
      - op: replace
        path: /spec/listeners/0/hostname   # первый listener, поле hostname
        value: notes.lab
      - op: replace
        path: /spec/listeners/1/hostname   # второй listener
        value: notes.lab
```

Примерный результат сборки:

```yaml
  listeners:
  - hostname: notes.lab
    name: http
    port: 80
    protocol: HTTP
  - hostname: notes.lab
    name: https
    port: 443
    protocol: HTTPS
```

`op: add` создаёт поле или перезаписывает существующее. `replace` и `remove` требуют, чтобы путь уже был, иначе падают (`remove`, например, с `Unable to remove nonexistent key`).

Осторожно: номер в `path` привязан к **порядку** в списке. Поменяют в базе listener'ы местами, и патч молча поправит не тот. Поэтому там, где слияние по имени подходит, бери его.

> **Проверь понимание:** нужно поменять образ у одного из двух контейнеров в поде и убрать у Gateway второй listener. Какой патч для чего?

<details markdown="1">
<summary>Ответ</summary>

Образ: стратегическое слияние (или готовый ключ `images:`, он дальше), контейнер выбирается по `name`. Listener: JSON-патч с `op: remove` и путём `/spec/listeners/1`, потому что Gateway это CRD, и слиянию без схемы не на что опереться.

</details>

> **Главное:** JSON-патч это список операций `add`, `replace`, `remove` по пути; индексы в пути привязаны к порядку, поэтому слияние по имени надёжнее.
{: .key}

### Готовые трансформеры: labels, images, генераторы ConfigMap

Для частых правок есть готовые ключи в `kustomization.yaml`, и патч на каждый объект писать не надо.

**`labels`** добавляет метки сразу всем ресурсам:

```yaml
labels:
  - pairs:
      environment: dev
    includeSelectors: false
```

**Селектор** (`selector`) это правило, по которому Deployment или StatefulSet находит свои поды по меткам (урок 5.2), и после создания объекта его менять нельзя. `includeSelectors: false` метку в селектор не пишет. Старый ключ `commonLabels` писал: Kustomize на него предупреждает `'commonLabels' is deprecated. Please use 'labels' instead`, а применение такого YAML поверх работающего объекта падает с ошибкой про неизменяемое поле.

**`images`** меняет имя или тег образа, находя его по имени образа:

```yaml
images:
  - name: nginx          # какой образ ищем (по имени, без тега)
    newTag: 1.30-alpine  # на какой тег меняем
```

**`configMapGenerator`** создаёт ConfigMap из литералов или файлов и добавляет к имени **хеш** содержимого (короткий «отпечаток»: изменился текст, изменился отпечаток). Например, при `LOG_LEVEL=info` имя было `web-config-hf678c7m2b`, после замены на `debug` стало `web-config-47668c6k28`. Новое имя Kustomize сам подставляет во все ссылки на ConfigMap.

Значит, меняется шаблон пода, и Kubernetes выкатывает поды заново. Это закрывает проблему из урока 5.6, когда ConfigMap изменили, а поды остались со старым конфигом. В Helm то же делала аннотация `checksum/config` (урок 5.9).

`secretGenerator` работает так же для Secret, но боевой пароль туда класть нельзя: файл лежит в git открытым текстом. Настоящие секреты приходят из Vault и подобных хранилищ (урок 9.2).

В проекте генератор не понадобится: ConfigMap приложения ведёт Helm.

> **Главное:** `labels` добавляет метки (с `includeSelectors: false`), `images` меняет образ, `configMapGenerator` создаёт ConfigMap с хешем и сам правит ссылки.
{: .key}

### Порядок сборки: что за чем происходит

Если патч «не видит» объект или метка появилась не там, дело часто в порядке сборки. Он зашит в инструмент и не зависит от порядка ключей в файле. **Трансформер** (transformer) это любая правка по уже собранным объектам: `patches`, `labels`, `images`, `namespace`. Патчи идут раньше остальных.

```mermaid
flowchart TD
    S1["1. resources<br>прочитать все файлы и вложенные каталоги (в том числе базу)"] --> S2["2. генераторы<br>создать ConfigMap и Secret из configMapGenerator / secretGenerator"]
    S2 --> S3["3. трансформеры: сначала patches<br>наложить патчи (слияние и JSON-патч)"]
    S3 --> S4["4. трансформеры: labels, images, namespace<br>(порядок между ними не важен), проходят по всем объектам"]
    S4 --> S5["5. вывод<br>напечатать итоговый YAML в stdout"]
```

Поэтому в патче пиши имена и namespace **как в базе**, а не как получится в итоге. И ещё: когда overlay ссылается на базу, база сначала целиком проходит эти пять шагов, и только потом overlay накладывает свои на её результат.

> **Прикинь сам:** ты хочешь найти StatefulSet патчем по метке `environment: dev`, которую добавляет `labels`. Получится ли?
{: .predict}

Нет: метки появляются на шаге 4, после патчей. Ищи цель по виду и имени из базы.

> **Главное:** порядок шагов фиксирован и не зависит от порядка ключей в файле: resources, генераторы, патчи, трансформеры, вывод; внутри `patches` патчи применяются по очереди сверху вниз, и второй видит результат первого.
{: .key}

### Namespace и объекты «на весь кластер»

У одних объектов есть namespace (Deployment, Service, StatefulSet, CronJob), другие относятся ко всему кластеру и namespace не имеют (сам Namespace, GatewayClass, StorageClass).

Ключ `namespace: notes` в `kustomization.yaml` ставит namespace всем объектам набора. Встроенные объекты кластерного уровня Kustomize знает и пропускает, а про CRD не знает, нужен им namespace или нет.

В «Заметках» это ломает две вещи. GatewayClass `eg`, общий на весь кластер, получает строку `namespace: notes`. А EnvoyProxy `notes-proxy` переезжает из `envoy-gateway-system` в `notes`, и ссылка `parametersRef` у Gateway перестаёт работать. Поэтому в базе namespace записан прямо в тех манифестах, где он нужен, а ключ `namespace:` мы не используем.

> **Главное:** ключ `namespace:` в `kustomization.yaml` ставит namespace всем объектам: для набора из обычных объектов это удобно, а для кластерных объектов и CRD ловушка, там namespace безопаснее писать в манифестах.
{: .key}

### Применение, удаление и «дрейф»

`kubectl apply` создаёт новые объекты и правит изменившиеся, но **не удаляет** те, которых в наборе больше нет. Убери из базы `60-pg-backup-cronjob.yaml`, примени, и CronJob `pg-backup` продолжит работать. `kubectl diff -k` этого тоже не покажет: он сравнивает только то, что есть в наборе. Убирать надо явно: `kubectl -n notes delete cronjob pg-backup`.

Автоматическая чистка называется **prune**: `kubectl apply -k КАТАЛОГ --prune -l МЕТКА`, где метка говорит, какие объекты считать «своими». Тот же prune включают в GitOps-контроллере.

Осторожно: `--prune` удаляет всё, что подходит под метку, но отсутствует в наборе, и с общей меткой или общим namespace можно снести чужое. Сначала прогони те же флаги с `--dry-run=server`, бери уникальную метку и не чисти общий namespace. Ручной `--prune` лучше оставить для тестовых стендов.

**GitOps** это подход, при котором git считается единственным источником правды, а программа в кластере (Flux или Argo CD, урок 9.3) приводит кластер к состоянию из git. Если кто-то поправил объект руками (`kubectl edit`), возникает **дрейф** (drift): кластер расходится с git. `kubectl diff -k` это покажет, а контроллер вернёт объект к виду из git.

> **Главное:** `apply` не удаляет лишнее; дрейф, то есть расхождение кластера с git, показывает `kubectl diff -k`.
{: .key}

### Три уровня проверки: сборка, diff, dry-run

Перед `apply` есть три проверки, от самой дешёвой к самой честной:

1. `kubectl kustomize КАТАЛОГ`: кластер не нужен. Ловит неверные пути и патч, не нашедший цель.
2. `kubectl diff -k КАТАЛОГ`: нужен кластер, менять он ничего не будет. Показывает построчно, что изменится на самом деле.
3. `kubectl apply -k КАТАЛОГ --dry-run=server`: API-сервер проверяет объекты как настоящие, но ничего не сохраняет. Ловит отказ самого Kubernetes: неверное поле, запрещённое изменение.

Например, ты поднял в overlay dev `limits.memory` с `256Mi` до `512Mi`. Сборка напечатает StatefulSet с `memory: 512Mi`, значит патч нашёл цель. `diff -k` покажет одно это поле (формат примерный):

```text
-          memory: 256Mi
+          memory: 512Mi
```

А серверный dry-run ответит `statefulset.apps/postgres configured (server dry run)`: API-сервер согласен.

Той же сборкой сравнивают окружения между собой. Вот фрагмент разницы dev и prod из задания 3 (формат примерный; `<(...)` подставляет вывод команды как файл):

```text
$ diff <(kubectl kustomize k8s/overlays/dev) <(kubectl kustomize k8s/overlays/prod)
<         cpu: 250m
<         memory: 256Mi
---
>         cpu: "1"
>         memory: 1Gi
<   - hostname: notes.lab
---
>   - hostname: prod.notes.lab
<   schedule: 0 */6 * * *
---
>   schedule: 0 * * * *
```

Отличия есть только там, где стоят патчи, и в метке `environment`, так что случайному расхождению спрятаться негде.

Осторожно: «собралось без ошибок» не значит «применится». Сборка не знает кластера и не поймает, например, попытку изменить неизменяемый `selector`: это видно только API-серверу. И ни одна проверка не заменяет наблюдение за приложением после выкатки.

> **Главное:** три уровня от дешёвого к честному: `kubectl kustomize`, `diff -k` (код 1 значит «есть различия»), `apply -k --dry-run=server`.
{: .key}

### Какой Kustomize работает: встроенный и отдельный

В `kubectl` вшита своя версия Kustomize, и она обычно отстаёт от отдельной программы `kustomize`. Встроенную показывает `kubectl version --client` (строка `Kustomize Version`). У Flux и Argo CD версия тоже своя, и на незнакомом ключе сборка там может упасть. Поэтому в CI проверяй той версией, что стоит в контроллере.

В чужих проектах встретишь ещё три ключа:

- `replacements` копирует значение из одного поля в другое (заменяет старые `vars`);
- `components` это переиспользуемый кусок настроек, который подключают в разные overlay, например «включить мониторинг»;
- `helmCharts` собирает чарт Helm прямо внутри Kustomize, но только с флагом `--enable-helm` (по умолчанию выключен, в `kubectl` тоже).

### Чего Kustomize не делает

У Kustomize нет:

- релизов и команды отката: историю ведёт git, откат это `git revert` плюс повторный `apply`;
- хуков «выполнить до обновления»: миграцию базы, для которой в Helm есть `pre-upgrade`, запускают отдельным Job ([урок 5.8](08-jobs-cronjob-daemonset.md)) перед `apply` или поручают GitOps-контроллеру;
- ожидания готовности: после `apply` смотри `kubectl rollout status`;
- шифрования секретов: правильные способы в [уроке 9.1](../09-secrets-gitops/01-secrets-problem-vault.md);
- циклов и условий: «по объекту на каждый элемент списка» это задача для Helm.

> **Главное:** у Kustomize нет релизов и отката, хуков, ожидания готовности, шифрования секретов, циклов и условий.
{: .key}

### Kustomize или Helm

Helm берут, когда приложение распространяют и у него много параметров (урок 5.9). Kustomize берут, когда манифесты свои, а окружения отличаются немногим.

| | Helm | Kustomize |
|---|---|---|
| Как параметризуется | шаблоны и values | патчи поверх готового YAML |
| Состояние | релиз хранится в кластере (Secret) | нет, есть только манифесты |
| Откат | `helm rollback` | `git revert` и повторный apply |
| Типичное место | чужие приложения, свой сервис с параметрами | окружения платформы, доработка чужих манифестов |

В «Заметках» работа уже разделена: приложение упаковано в чарт, а платформа (namespace, Gateway, Postgres, CronJob) живёт обычным YAML, и окружения для неё различаем Kustomize. Поэтому в `resources` базы нет файлов `10`, `20`, `32`, `50`: ими владеет Helm.

> **Проверь понимание:** у тебя чужой чарт мониторинга, нужно поменять одну метку и лимиты, а форкать (копировать себе) его не хочется. Что сделаешь?

<details markdown="1">
<summary>Ответ</summary>

Отрендерю чарт командой `helm template` и наложу патчи Kustomize на результат. Тогда обновление чарта не превратится в слияние веток.

</details>

> **Главное:** Helm для распространяемого приложения с параметрами, Kustomize для своих манифестов и окружений; в проекте они работают вместе.
{: .key}

## Практика

Задания 2 и 3 идут в кластере `kind-notes` из урока 5.1. Задание 1 не трогает кластер: только `kubectl kustomize`. Выводы команд к кластеру в уроке помечены как «формат примерный»: у тебя номера ревизий, имена и время будут другими.

### Задание 1. База и overlay с нуля

**Цель:** понять сборку на минимальном примере, не рискуя проектом.

**Предскажи:** в base у Deployment `web` одна реплика и образ `nginx:1.30`. В overlay `prod` ты поставишь 3 реплики и образ `nginx:1.30-alpine`. Что напечатает `kubectl kustomize` для overlay: два Deployment или один? А файл `base/deployment.yaml` изменится?

<details markdown="1">
<summary>Ответ</summary>

Один Deployment с 3 репликами и новым образом. Файл базы не меняется: патч применяется только в памяти при сборке.

</details>

**Разбор команд перед запуском:**

- `mkdir -p A B` создаёт каталоги (`-p` создаёт и промежуточные, и не ругается, если каталог уже есть); `~` это твой домашний каталог; `&& cd ~/kz-demo` переходит в него, если предыдущая команда успешна.
- `cat > файл <<'EOF' ... EOF` записывает текст между строками `EOF` в файл (**heredoc**, «здесь-документ», урок 1.6). Кавычки вокруг `EOF` нужны, чтобы оболочка ничего не подставляла внутри текста.
- `grep -E 'replicas|image:'` оставляет строки, где есть `replicas` или `image:` (`-E` расширенные регулярки, `|` значит «или»).

**Шаги:**

1. Создай каталоги и базовые файлы:

```bash
mkdir -p ~/kz-demo/base ~/kz-demo/overlays/prod && cd ~/kz-demo

cat > base/deployment.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginx:1.30
EOF

cat > base/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
EOF
```

2. Патч и overlay:

```bash
cat > overlays/prod/replicas.yaml <<'EOF'
# Стратегическое слияние: kind и name находят цель, остальное сливается
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
EOF

cat > overlays/prod/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../../base
patches:
  - path: replicas.yaml
images:
  # Меняем только тег, не трогая описание контейнера
  - name: nginx
    newTag: 1.30-alpine
EOF
```

3. Собери оба уровня и сравни:

```bash
kubectl kustomize base | grep -E 'replicas|image:'
kubectl kustomize overlays/prod | grep -E 'replicas|image:'
```

**Что должно получиться:**

```text
  replicas: 1
      - image: nginx:1.30
  replicas: 3
      - image: nginx:1.30-alpine
```

**Как читать вывод:** первые две строки это база (1 реплика, образ `nginx:1.30`), следующие две это overlay `prod` (3 реплики, тег `1.30-alpine`). Перед `image:` стоит дефис: Kustomize печатает поля в алфавитном порядке, `image` идёт раньше `name`, поэтому начинает элемент списка. Файл `base/deployment.yaml` при этом не менялся: убедись через `cat base/deployment.yaml`.

Если хочешь увидеть весь YAML базы, запусти `kubectl kustomize base`: увидишь тот же Deployment, но с ключами по алфавиту (`apiVersion`, `kind`, `metadata`, `spec`), потому что Kustomize пересобирает YAML заново.

**Объясни себе:**

- Откуда Kustomize знает, к какому Deployment относится `replicas.yaml`?
- Почему `images` не нужно указывать имя контейнера `web`?

**Типичные ошибки:**
- `error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '/home/ubuntu/kz-demo'` (путь у тебя свой): команда запущена не на каталоге с `kustomization.yaml`; укажи `base` или `overlays/prod`.
- `error: accumulating resources: accumulation err='accumulating resources from 'deployment.yml': evalsymlink failure on '.../base/deployment.yml' : lstat .../base/deployment.yml: no such file or directory'`: в `resources` опечатка в расширении; имя файла должно совпадать буква в букву (текст получен настоящим запуском).

### Задание 2. База платформы «Заметок»

**Цель:** собрать `k8s/base/` в единое целое и применить его, не сломав то, что уже работает.

**Предскажи:** в `k8s/base/` лежат `00-namespace.yaml`, `30-envoyproxy.yaml`, `31-gateway.yaml`, `40-postgres.yaml`, `60-pg-backup-cronjob.yaml`. Файлы `10`, `20`, `32`, `50` уже не там: их заменил Helm-чарт. Что случится, если ты по привычке добавишь в `resources` и их?

<details markdown="1">
<summary>Ответ</summary>

Приложением владеет Helm-релиз `notes`. Повторное создание тех же Deployment, Service и HTTPRoute через `kubectl apply` даст конфликт владельцев, а после следующего `helm upgrade` две системы будут перетирать друг друга. В базу входит только то, чем не управляет Helm.

</details>

**Разбор команд перед запуском:**

- `kubectl kustomize k8s/base | grep -E '^kind:' | sort | uniq -c`: собираем базу, оставляем строки, которые начинаются (`^`) с `kind:`, сортируем и считаем одинаковые (`uniq -c` пишет число повторов перед строкой).
- `kubectl apply -k k8s/base --dry-run=server` отправляет результат API-серверу «понарошку»: сервер проверяет, но не сохраняет.
- `kubectl diff -k k8s/base; echo "код выхода: $?"`: `diff` сравнивает с живым кластером; `;` запускает следующую команду в любом случае; `$?` это код завершения предыдущей (0 различий нет, 1 есть).

**Шаги:**

1. Создай `~/notes/k8s/base/kustomization.yaml`. Это файл-перечень: он говорит Kustomize, какие файлы входят в базу:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
# Только платформа. Приложение (Deployment, Service, HTTPRoute, ConfigMap) ведёт Helm.
resources:
  - 00-namespace.yaml
  - 30-envoyproxy.yaml
  - 31-gateway.yaml
  - 40-postgres.yaml
  - 60-pg-backup-cronjob.yaml
```

2. Собери и посчитай ресурсы по видам:

```bash
cd ~/notes
kubectl kustomize k8s/base | grep -E '^kind:' | sort | uniq -c
```

3. Проверь, что API-сервер принимает результат, и посмотри разницу с живым кластером:

```bash
kubectl apply -k k8s/base --dry-run=server
kubectl diff -k k8s/base; echo "код выхода: $?"
```

**Что должно получиться:** список видов включает `Namespace`, `EnvoyProxy`, `GatewayClass`, `Gateway`, `StatefulSet`, `Service`, `PersistentVolumeClaim`, `CronJob` (точный набор зависит от ваших файлов 5.4 и 5.8), `dry-run` печатает строки вида `statefulset.apps/postgres unchanged (server dry run)`, а `diff` заканчивается кодом `0`: база совпадает с тем, что уже работает. Если бы в базе что-то отличалось от кластера, вместо `unchanged` стояло бы `configured`.

```text
   1 kind: CronJob
   1 kind: EnvoyProxy
   1 kind: Gateway
   1 kind: GatewayClass
   1 kind: Namespace
   1 kind: PersistentVolumeClaim
   1 kind: Service
   1 kind: StatefulSet
```

**Как читать вывод:** число слева это сколько объектов такого вида в базе, вид справа. В файлах базы могут быть и другие объекты (например PVC), тогда список у тебя будет длиннее: главное, что нет `Deployment` и `HTTPRoute` приложения. Строки `dry-run` с `unchanged (server dry run)` значат «принято, изменений нет», а `configured (server dry run)` значит «принято, объект изменится». Код `0` после `diff` значит «git и кластер совпадают»; если ты что-то правил в кластере руками, увидишь код `1` и разницу.

**Объясни себе:**
- Почему `kubectl diff` возвращает код 1, если различия есть, и как это использовать в CI?
- Почему нельзя писать `namespace: notes` в `kustomization.yaml`, если в базе есть GatewayClass? (Подсказка: Kustomize добавит `namespace: notes` даже к GatewayClass, а он общий на весь кластер и namespace не имеет.)

**Типичные ошибки:**
- `error: accumulating resources: accumulation err='accumulating resources from '31-gateway.yml': ...`: в `resources` не то расширение; в проекте файлы называются `.yaml`.
- `error: must build at directory: not a valid directory: evalsymlink failure on '/home/user/notes/k8s/bas' ...`: опечатка в пути к каталогу.

### Задание 3. Overlays dev и prod (шаг проекта)

**Цель:** описать отличия окружений патчами и применить dev к кластеру.

**Предскажи:** dev патчит `postgres` до 50m CPU и 128Mi памяти, prod до 250m и 512Mi. Ты применишь только dev. Перезапустится ли под `postgres-0`, если у StatefulSet поменялся шаблон пода?

<details markdown="1">
<summary>Ответ</summary>

Да. Ресурсы лежат в `spec.template`, поэтому StatefulSet заменит под (порядок и тома сохранятся, данные остаются в PVC). Поэтому такие правки делаем осознанно и не в час пик.

</details>

**Разбор команд:** `kubectl -n notes get sts postgres -o jsonpath='{.spec.template.spec.containers[*].name}'` достаёт из объекта одно поле: `-n notes` namespace, `sts` короткое имя StatefulSet, `-o jsonpath=` вывести только путь по полям, `[*]` значит «у всех элементов списка». `diff <(A) <(B)` сравнивает вывод двух команд как двух файлов (`<( )` подставляет вывод команды как файл, урок 1.6). `rollout status sts/postgres --timeout=180s` ждёт до 3 минут, пока StatefulSet обновится.

**Шаги:**

1. Проверь имя контейнера в StatefulSet (патч слияния опирается на него):

```bash
kubectl -n notes get sts postgres -o jsonpath='{.spec.template.spec.containers[*].name}'; echo
```

Ожидается `postgres`. Если у тебя другое имя, подставь его в патчах ниже.

2. Общие патчи dev, `k8s/overlays/dev/postgres-resources.yaml`:

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
  namespace: notes    # обязателен: в базе у объекта указан namespace, без него патч не найдёт цель
spec:
  template:
    spec:
      containers:
        - name: postgres      # контейнер ищется по имени
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
            limits:
              cpu: 250m
              memory: 256Mi
```

3. `k8s/overlays/dev/kustomization.yaml`:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../../base
labels:
  # includeSelectors: false, чтобы не менять неизменяемый selector
  - pairs:
      environment: dev
    includeSelectors: false
patches:
  - path: postgres-resources.yaml
  # Хост Gateway: JSON-патч, у CRD нет схемы для слияния
  - target:
      kind: Gateway
      name: notes-gw
    patch: |-
      # hostname в базе из урока 5.4 уже есть, поэтому replace
      - op: replace
        path: /spec/listeners/0/hostname
        value: notes.lab
      - op: replace
        path: /spec/listeners/1/hostname
        value: notes.lab
  # Бэкап в dev раз в 6 часов
  - target:
      kind: CronJob
      name: pg-backup
    patch: |-
      - op: replace
        path: /spec/schedule
        value: "0 */6 * * *"
```

4. Prod: создай `k8s/overlays/prod/` с нуля и напиши два файла сам. В `kustomization.yaml` нужны `resources: [../../base]`, метка `environment: prod` и три патча: `postgres-resources.yaml` (слияние), hostname Gateway и расписание CronJob (оба JSON-патчем, как в dev). Копировать dev целиком не стоит: так в prod легко унести dev-значения. В `postgres-resources.yaml` задай все четыре числа (`requests` и `limits`), а не только `requests`:

| Что | dev | prod |
|---|---|---|
| `environment` | dev | prod |
| Postgres requests | 50m, 128Mi | 250m, 512Mi |
| Postgres limits | 250m, 256Mi | 1, 1Gi |
| hostname обоих listener | notes.lab | prod.notes.lab |
| `schedule` CronJob | `0 */6 * * *` | `0 * * * *` |

5. Сравни окружения и примени dev:

```bash
cd ~/notes
diff <(kubectl kustomize k8s/overlays/dev) <(kubectl kustomize k8s/overlays/prod)
kubectl apply -k k8s/overlays/dev
kubectl -n notes rollout status sts/postgres --timeout=180s
kubectl -n notes get sts postgres -o jsonpath='{.spec.template.spec.containers[0].resources.requests}'; echo
```

**Что должно получиться:** `diff` показывает только строки про `environment`, ресурсы, hostname и расписание (метка `environment` у каждого объекта, `cpu` и `memory`, два `hostname`, `schedule`); после `apply` StatefulSet перекатился, а в кластере стоят dev-значения.

Фрагмент `diff` про расписание и хост (формат примерный, `<` это dev, `>` это prod):

```text
<   schedule: 0 */6 * * *
---
>   schedule: 0 * * * *
...
<   - hostname: notes.lab
---
>   - hostname: prod.notes.lab
```

```text
statefulset rolling update complete 1 pods at revision postgres-6c9d5b7f8...
{"cpu":"50m","memory":"128Mi"}
```

Формат примерный: номер ревизии у тебя будет другим.

**Как читать вывод:** `statefulset rolling update complete 1 pods` значит, что под `postgres-0` пересоздан с новым шаблоном и снова готов. Последняя строка это ресурсы, которые теперь стоят в кластере: dev-значения из патча. Данные Postgres остались, потому что лежат в PVC, а не в поде.

Файлы лежат в твоём репозитории `~/notes/k8s/base` и `~/notes/k8s/overlays`.

**Объясни себе:**
- Почему prod мы не применяем в тот же namespace `notes` на этом же кластере?
- Чем плох `commonLabels` вместо `labels` с `includeSelectors: false`?
- Хост Gateway задан в overlay, а хост HTTPRoute в values чарта. Что произойдёт, если они разойдутся? (Маршрут не будет принят Gateway, снаружи будет 404.)

**Типичные ошибки:**
- `The StatefulSet "postgres" is invalid: spec: Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template', ... are forbidden` (на сервере 1.36 нашего kind; с Kubernetes 1.37 текст другой: `spec.volumeClaimTemplates: Invalid value: ...: field is immutable`): ты попытался патчем поменять `volumeClaimTemplates` (размер диска); размер тома StatefulSet после создания не меняется, расширяй PVC отдельно.
- `error: no matches for Id StatefulSet.v1.apps/postgres.[noNs]; failed to find unique target for patch StatefulSet.v1.apps/postgres.[noNs]`: в патче не совпали `kind` или `name` с базой.
- HTTPRoute не получает статус Accepted: хост в listener не совпал с `hostnames` маршрута; проверь `kubectl -n notes get httproute -o yaml`.

> Нейросеть может сгенерировать патч с несуществующим полем. Всегда запускай kubectl kustomize и kubectl diff -k до apply.
{: .ai}

## Сломай и почини

Скрипт ломает overlay `dev` в твоём `~/notes` тремя разными способами, кластер не трогает. Скачай скрипт, сверь контрольную сумму и запускай без `sudo`. Сумма защищает только от обрыва загрузки, но не от подмены файла в репозитории: на работе чужие скрипты сначала читают и только потом запускают. Здесь скрипт короткий, его можно прочесть сразу, но интереснее сначала найти причину сам, а прочесть после решения: так видно, как сделана поломка.

```bash
curl -fsSL -o /tmp/break-5.10.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/5.10/break.sh
echo "9d4f6108973d62fa4a901f7240d824fe2d70052b291df35d132f6d17b533b097  /tmp/break-5.10.sh" | sha256sum -c -
bash /tmp/break-5.10.sh 1        # затем 2 и 3 по очереди; после каждого чини руками или командой fix
kubectl kustomize ~/notes/k8s/overlays/dev
```

Перед первой правкой скрипт сохраняет копии файлов в `~/.cache/break-5.10`. `bash /tmp/break-5.10.sh fix` возвращает overlay в исходное состояние (безопасно запускать повторно).

### Симптом

`kubectl kustomize` (а значит и `kubectl apply -k`) падает, ничего в кластере не меняется. Текст ошибки отличается в трёх сценариях.

### Гипотезы

1. Патч ссылается на ресурс, которого нет в базе (опечатка в имени, виде или namespace).
2. В `kustomization.yaml` неверный путь: к базе или к файлу патча.
3. Один и тот же ресурс попал в набор дважды под разными файлами.

### Проверки

```bash
kubectl kustomize ~/notes/k8s/base > /dev/null && echo "база собирается"
kubectl kustomize ~/notes/k8s/overlays/dev > /dev/null
```

`> /dev/null` выбрасывает обычный вывод, остаются только ошибки. Если база собирается, а overlay нет, дело в overlay. Дальше читай первую строку ошибки: в ней названы и файл, и ресурс.

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**Сценарий 1. Цель патча не найдена.**

```text
error: no resource matches strategic merge patch "StatefulSet.v1.apps/postgress.notes": no matches for Id StatefulSet.v1.apps/postgress.notes; failed to find unique target for patch StatefulSet.v1.apps/postgress.notes
```

В `postgres-resources.yaml` стоит `name: postgress`. Идентификатор в ошибке (`StatefulSet.v1.apps/postgress.notes`: вид, версия, группа, имя и namespace) сравни с базой: `kubectl kustomize k8s/base | grep -A3 'kind: StatefulSet'`. Исправь имя на `postgres`. Урок: Kustomize не применяет патчи «на авось», ошибка появляется при сборке, а не в кластере.

**Сценарий 2. Неверный путь.**

```text
error: accumulating resources: accumulation err='accumulating resources from '../../bas': evalsymlink failure on '/home/ubuntu/notes/k8s/bas' : lstat /home/ubuntu/notes/k8s/bas: no such file or directory'
```

(Пути у тебя свои, суть та же.) Путь в `resources` считается от каталога с `kustomization.yaml`. Из `k8s/overlays/dev` база лежит в `../../base`, а в файле `../../bas`. То же правило для `path:` патчей.

**Сценарий 3. Конфликт имён.**

```text
error: accumulating resources: accumulation err='merging resources from 'extra-postgres.yaml': may not add resource with an already registered id: StatefulSet.v1.apps/postgres.notes': must build at directory: ...
```

В overlay добавили файл `extra-postgres.yaml` с ещё одним StatefulSet `postgres`. Такой ресурс уже есть в базе; чтобы изменить его, нужен патч, а не второй экземпляр. Убери файл из `resources` и оформи правку как патч.

</details>

## ИИ в помощь

Нейросеть хорошо объясняет ошибки сборки Kustomize и пишет патчи, но не знает твою базу и может промахнуться в именах и отступах. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** разобрать ошибку сборки.

```text
Я учу Kustomize. Сборка kubectl kustomize упала с ошибкой:
<вставь текст ошибки>
Вот патч и kustomization.yaml: <вставь без паролей>. Объясни по частям идентификатор из сообщения
и дай три проверки от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** сверь вид, имя и namespace в патче с базой и перезапусти сборку. Типичная ошибка: нейросеть советует поменять базу, хотя править нужно патч.

**Задача:** выбрать между слиянием и JSON-патчем.

```text
Нужно в overlay сделать вот что: <опиши правку: поменять образ, удалить элемент списка, добавить поле>.
Скажи, какой патч подойдёт (стратегическое слияние или JSON 6902) и почему, и напиши патч.
```
{: .wrap}

**Проверь ответ:** примени патч через `kubectl kustomize` и посмотри результат. Типичная ошибка: JSON-патч с индексом списка, который ломается при смене порядка элементов.

**Задача:** сравнить Helm и Kustomize для своего случая.

```text
У меня <опиши: свои манифесты, чужое приложение, два-три окружения>. Что выбрать, Helm или Kustomize,
и в каком случае их стоит совместить? Дай по два довода за и против.
```
{: .wrap}

**Проверь ответ:** сверь доводы с таблицей сравнения из теории. Типичная ошибка: нейросеть выбирает «модный» инструмент, не спросив, нужны ли тебе шаблоны и откат.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Kustomize | Инструмент (встроен в `kubectl`), который накладывает правки на готовые манифесты без шаблонов |
| База (base) | Общие манифесты для всех окружений |
| Overlay | Каталог поверх базы: ссылка на неё и правки для конкретного окружения |
| Патч (patch) | Одна правка: что и у какого объекта поменять |
| Сборка (build) | Наложение правок на базу, результат печатается как обычный YAML |
| `kustomization.yaml` | Файл для Kustomize с перечнем ресурсов и правок (не манифест Kubernetes) |
| Стратегическое слияние | Патч в виде куска манифеста; цель ищется по виду, имени и namespace, списки сливаются по `name` |
| JSON-патч (RFC 6902) | Список операций `add`, `replace`, `remove` с адресом поля; нужен для удаления и для CRD |
| CRD | Расширение Kubernetes: объекты, которые добавили сторонние программы (Gateway) |
| Selector (селектор) | Правило, по которому Deployment или StatefulSet находит свои поды; после создания не меняется |
| `labels` и `commonLabels` | Добавление меток всем объектам; `commonLabels` ещё пишет их в selector и считается устаревшим |
| `configMapGenerator` | Создаёт ConfigMap и добавляет к имени хеш содержимого, чтобы смена конфига перекатывала поды |
| Хеш (hash) | Короткий «отпечаток» текста: изменился текст, изменился отпечаток |
| `kubectl diff -k` | Сравнение результата сборки с живым кластером; код выхода 1, если есть различия |
| Dry-run на сервере | Проверка API-сервером без сохранения изменений |
| Prune | Удаление из кластера объектов, которых больше нет в наборе манифестов |
| `diff` | Программа и слово для сравнения двух текстов: показывает только отличающиеся строки |
| Валидный YAML | Текст, который понимает любая программа для YAML без подстановок |
| Dry-run | Пробный запуск: всё проверяется, но ничего не сохраняется |

{% endraw %}

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

{% raw %}

## Проверено на версиях

Проверено запуском на этом Mac (без кластера):

- kubectl 1.37.1 с встроенным Kustomize v5.8.1 (`kubectl version --client`): `kubectl kustomize` для примера из задания 1, для overlays dev и prod на тестовой базе (файлы базы с теми же именами и namespace, что в уроках 5.4, 5.5 и 5.8, но содержимое упрощено), для `labels`, `commonLabels`, `images`, `configMapGenerator`, JSON-патча Gateway (вариант с `op: add`; вывод для `op: replace` на базе с готовым `hostname` в уроке примерный и отдельным запуском не проверялся); тексты ошибок сценариев 1, 2, 3 и ошибки про namespace получены настоящим запуском.
- Скрипт `break.sh`: `shellcheck` без замечаний, сценарии 1, 2, 3 и `fix` (по два запуска подряд) прогнаны на копии тестовой базы.

Не прогонялось (кластер не запускался): `kubectl apply -k`, `kubectl diff -k`, `--dry-run=server`, `rollout status` и их вывод (формат взят из документации kubectl). Версии kind v0.33.0, Envoy Gateway v1.9.2, PostgreSQL 18, nginx 1.30 и Helm v4 взяты из соседних уроков и не перепроверялись. Отдельный бинарь `kustomize` не использовался: работает встроенный в `kubectl`.

## Итог урока: ты умеешь

- [ ] умею собрать base и overlay и объяснить, чем `kubectl kustomize` отличается от `apply -k`
- [ ] умею объяснить, почему путь в `resources` считается от каталога с `kustomization.yaml`
- [ ] умею менять ресурс стратегическим слиянием и JSON-патчем и выбирать между ними
- [ ] умею объяснить, по чему патч находит свою цель (вид, имя, namespace) и почему это важно
- [ ] умею использовать `labels`, `images` и `configMapGenerator` вместо ручных правок
- [ ] умею читать три типовые ошибки сборки: цель патча не найдена, неверный путь, конфликт имён
- [ ] умею сравнить окружения через `diff` и проверить изменения `kubectl diff -k` до применения
- [ ] умею объяснить, почему приложение ведёт Helm, а платформу Kustomize, и как они сочетаются
- [ ] умею ответить на собеседовании «Helm или Kustomize» с критериями выбора

{% endraw %}

**Дальше:** [Урок 5.11: Масштабирование: HPA и metrics-server](11-scaling-hpa.md)
