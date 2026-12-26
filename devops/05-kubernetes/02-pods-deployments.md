---
layout: lesson
title: "Поды и Deployment: запускаем «Заметки»"
topic: 5
lesson: "5.2"
time: "3.5 ч"
---

## Зачем это нужно

В Compose ты говорил: «запусти этот контейнер». В Kubernetes говоришь иначе: «хочу три копии приложения, всегда», и кластер сам следит, чтобы так и было. Представь, что из трёх копий одна упала:

```text
Нужно копий:      3
Сейчас работает:  2   (одна упала)
Кластер решает:   запустить ещё одну, чтобы снова было 3
```

Шаг проекта: в кластере kind появляется Deployment `notes` в namespace `notes`: 3 реплики образа `notes:0.4.0`, данные в `emptyDir` (временная папка, которая живёт, пока жив под; после удаления пода заметки пропадают, это осознанный долг до урока 5.5), файл `k8s/base/10-deployment.yaml`.

## Что нужно знать

- [Урок 5.1: зачем Kubernetes и кластер kind](01-why-k8s-cluster.md): у тебя есть кластер `notes`, контекст `kind-notes` и namespace `notes`; ты знаешь, что такое желаемое и фактическое состояние, контроллер (программа, которая сравнивает желаемое с реальным и исправляет расхождение), манифест (YAML-файл с описанием объекта) и метка (пара «ключ = значение» на объекте; в этом уроке разберём подробнее).
- [Урок 4.2: Dockerfile и образ](../04-docker/02-dockerfile.md): образ `notes`, порт 8080, пользователь uid 10001 (номер непривилегированного пользователя, под которым работает приложение), переменные окружения (пары «имя = значение», которые программа читает при старте; так ей передают настройки).
- [Урок 4.7: образы и реестр](../04-docker/07-images-registry.md): образ `ghcr.io/<github-user>/notes:0.4.0` и почему тег `latest` не используем.
- [Урок 4.9: диагностика Docker](../04-docker/09-docker-troubleshooting.md): `logs`, `inspect`, `exec`, код выхода 137.
- [Урок 1.4: процессы и сигналы](../01-linux/04-processes-signals.md): что такое SIGTERM (вежливая просьба завершиться) и SIGKILL (немедленное убийство процесса), пригодится при удалении подов.

## Картина целиком

Представь бригаду на стройке.

- **Рабочий** это твой контейнер: делает работу, но сам по себе за собой не следит.
- **Вагончик** это под (Pod): в нём работает один рабочий, иногда с помощником. У вагончика свой номер телефона (IP-адрес), и всё, что внутри, общается друг с другом по внутренней связи. Вагончик одноразовый: сломался, привезли новый с новым номером.
- **Бригадир** это ReplicaSet. Ему сказали: «На объекте всегда три вагончика». Он пересчитывает их и, если не хватает, заказывает ещё.
- **Прораб** это Deployment. Он руководит бригадирами и умеет менять версию работы: нанимает нового бригадира с новыми инструкциями, постепенно переводит вагончики к нему, а старого бригадира держит про запас на случай отката.

```mermaid
flowchart TD
    %% look watch: D R | app: P1 P2 P3
    D["Deployment notes<br>хочу 3 копии образа notes:0.4.0"] -->|"владеет"| R["ReplicaSet notes-6d8c9b7f5<br>3 пода с меткой app.kubernetes.io/name=notes"]
    R -->|"владеет"| P1["Pod ...x2k7p<br>контейнер, свой IP"]
    R -->|"владеет"| P2["Pod ...a1b2c<br>контейнер, свой IP"]
    R -->|"владеет"| P3["Pod ...z3y4x<br>контейнер, свой IP"]
```

На схеме есть **метка** (label): пара «ключ = значение», приклеенная к объекту, как стикер на коробку. ReplicaSet по стикеру `app.kubernetes.io/name=notes` узнаёт «свои» поды, ведь имена у них случайные.

Ты пишешь один файл, `10-deployment.yaml`, и отдаёшь его кластеру. Всё, что ниже Deployment на схеме, кластер создаёт сам.

## Теория

### Под: минимальная единица запуска

Иногда программе нужен помощник, который всегда рядом: сборщик логов или прокси (посредник, через который идёт трафик). Им надо быть на одной машине и видеть друг друга по `localhost`. Поэтому Kubernetes управляет не контейнерами, а **подами**.

Под это обёртка вокруг одного или нескольких контейнеров, которые:

- всегда работают на **одном узле**;
- делят **один IP-адрес** и один набор портов;
- могут делить **тома** (volumes, папки, подключаемые в контейнеры, как `-v` в Docker, [урок 4.3](../04-docker/03-storage-networks.md)).

Обычно в поде один контейнер, твоё приложение. Второй, который работает рядом и помогает, называют sidecar («коляска мотоцикла»). Контейнер, который отрабатывает и завершается до старта основных (миграции базы, ожидание зависимости), это init-контейнер (init container). Init-контейнеры запускаются по очереди. А с `restartPolicy: Always` такой контейнер не завершается и остаётся рядом: это нативный sidecar, он стартует раньше приложения и останавливается после него.

Под с двумя контейнерами, только для чтения, не применяй:

```yaml
apiVersion: v1                 # основная группа API
kind: Pod                      # тип объекта: под
metadata:
  name: demo                   # имя пода
spec:                          # желаемое состояние
  containers:                  # список контейнеров пода (дефис = один элемент списка)
    - name: app                # первый контейнер: приложение
      image: busybox:1.37
      command: ["sh", "-c", "while true; do date > /shared/now; sleep 5; done"]
      volumeMounts:            # куда подключить том внутри контейнера
        - name: shared
          mountPath: /shared
    - name: reader             # второй контейнер, «коляска»: читает то, что пишет первый
      image: busybox:1.37
      command: ["sh", "-c", "while true; do cat /shared/now; sleep 5; done"]
      volumeMounts:
        - name: shared
          mountPath: /shared
  volumes:                     # тома пода: общие для всех его контейнеров
    - name: shared
      emptyDir: {}             # пустая папка, которая живёт, пока жив под
```

`app` пишет время в файл, `reader` читает его из общего тома `shared`. Ключ `command` заменяет команду запуска из образа. Стартуют и удаляются оба контейнера вместе.

> **Прикинь сам:** в поде два контейнера, первый слушает порт 8080. Как второй достучится до него?
{: .predict}

По `localhost:8080`: IP и порты у них общие. Поэтому же два контейнера одного пода не могут слушать один порт.

Осторожно: «голый» под, созданный манифестом `kind: Pod` или командой `kubectl run`, в работе не держат. Умрёт или удалят, и его никто не вернёт: нет **контроллера**, объекта, который следит за числом копий. Поэтому поды создают через контроллеры: ReplicaSet и Deployment.

> **Главное:** под это контейнеры на одном узле с общим IP и томами, а восстанавливать его может только контроллер.
{: .key}

### Жизненный цикл пода и статусы, которые ты будешь видеть

При любой проблеме первым смотрят колонку `STATUS` в `kubectl get pods`. У пода есть ещё крупный этап, **фаза** (`phase`) в поле `status`:

| Фаза | Значение |
|---|---|
| `Pending` | Под принят кластером, но контейнеры ещё не запущены: идёт выбор узла или скачивание образа. Если `Pending` висит долго, смотри Events в `describe` |
| `Running` | Под назначен на узел, хотя бы один контейнер работает |
| `Succeeded`, `Failed` | Все контейнеры завершились (успешно или нет), для разовых задач |
| `Unknown` | Кластер потерял связь с узлом и не знает состояние |

Колонка `STATUS` подробнее фазы, в ней видны причины:

| STATUS | Что происходит |
|---|---|
| `ContainerCreating` | Узел назначен, kubelet готовит контейнер: скачивает образ, подключает тома |
| `ErrImagePull`, `ImagePullBackOff` | Образ скачать не удаётся; `BackOff` значит «повторяю с нарастающей паузой» |
| `CrashLoopBackOff` | Контейнер стартует, падает, кластер перезапускает его с растущей паузой |
| `Terminating` | Под удаляется |

Удаление пода идёт так (SIGTERM это вежливая просьба завершиться, SIGKILL убивает сразу, [урок 1.4](../01-linux/04-processes-signals.md)):

```mermaid
flowchart TD
    %% look cmd: A | warn: B | bad: E
    A["t=0: kubectl delete pod<br>Terminating, под убирают из получателей трафика"] --> B["t=0: SIGTERM<br>kubelet: заканчивай"]
    B --> C{"Вышел за 30 секунд?"}
    C -->|да| D["Под удалён"]
    C -->|"нет, t=30"| E["SIGKILL<br>принудительно"]
    E --> D
```

Эти 30 секунд это значение `terminationGracePeriodSeconds` по умолчанию. «Заметки» по SIGTERM пишут в лог `shutting down` и выходят.

`CrashLoopBackOff` и `RESTARTS 5` значат, что контейнер уже пять раз перезапускали, а он снова падает. Пауза между попытками растёт: по умолчанию 10, 20, 40 секунд и до потолка в 5 минут (зависит от версии и настроек kubelet). Образ тут скачан, иначе был бы `ImagePullBackOff`, поэтому ищи ошибку **внутри** приложения: логи упавшего запуска и код выхода.

> **Прикинь сам:** под показывает `Pending`, а в `describe` уже есть `Pulling image`. Это ошибка планировщика?
{: .predict}

Нет: образ качают после выбора узла, значит, планировщик отработал. В колонке `STATUS` этот этап обычно виден как `ContainerCreating`.

Осторожно: `Running` значит только «процесс запущен». Готово ли приложение принимать запросы, проверяют пробы ([урок 5.7](07-probes-resources-rollouts.md)).

> **Проверь понимание:** что общего у `ImagePullBackOff` и `CrashLoopBackOff` и чем различаются причины?

<details markdown="1">
<summary>Ответ</summary>

Общее: `BackOff`, кластер повторяет попытку с растущей паузой. При `ImagePullBackOff` контейнер ни разу не запускался, образ не скачался (опечатка, нет прав). При `CrashLoopBackOff` образ есть и контейнер стартует, но процесс падает.

</details>

> **Главное:** `ImagePullBackOff` значит «образ не скачать», `CrashLoopBackOff` значит «процесс падает», а `Running` не гарантирует готовность.
{: .key}

### ReplicaSet: держит число копий

ReplicaSet хранит три вещи: сколько нужно копий (`replicas`), по какому признаку узнавать «свои» поды (**селектор**, selector: условие по меткам) и **шаблон пода** (template). Дальше это цикл согласования из [урока 5.1](01-why-k8s-cluster.md): посчитал подходящие поды, сравнил с `replicas`, добавил или убрал разницу. В созданные поды он записывает себя как владельца (`ownerReferences`): удалишь владельца, кластер уберёт и то, чем тот владел.

Отдельный ReplicaSet с `replicas: 3` и селектором `app.kubernetes.io/name=notes`:

| Событие | Подходящих подов | Действие ReplicaSet |
|---|---|---|
| Старт | 0 | создать 3 |
| Удалили один под руками | 2 | создать 1 |
| Вручную запустили ещё под с меткой `app.kubernetes.io/name=notes` | 4 | удалить 1 (он подходит под селектор, значит «свой») |
| Убрали метку `app.kubernetes.io/name` у одного пода | 2 (тот больше не подходит) | создать 1; «освобождённый» под остаётся жить сам по себе |

Последняя строка полезна на практике: поду устраивают «карантин», снимая метку. ReplicaSet тут же запускает замену, а подозрительный под остаётся для разбора.

> **Проверь понимание:** у отдельного ReplicaSet `replicas: 3`, а подходящих под селектор подов пять: три его и два запущены руками. Что он сделает?

<details markdown="1">
<summary>Ответ</summary>

Удалит два лишних: он считает всё, что подходит под селектор, и не смотрит на происхождение. У ReplicaSet от Deployment в селекторе есть ещё метка `pod-template-hash`, поэтому случайные ручные поды он не тронет.

</details>

Руками ReplicaSet почти не создают, это делает Deployment. И если поменять шаблон в ReplicaSet, живые поды останутся прежними.

> **Главное:** ReplicaSet добирает разницу между `replicas` и числом подходящих подов, а обновлять образ не умеет.
{: .key}

### Deployment: обновления над ReplicaSet

Нужен ещё объект, который выкатывает новые версии без простоя и откатывает назад. Это Deployment. Он владеет ReplicaSet `notes-<хэш>`, а тот подами `notes-<хэш>-<случайные символы>`.

**Хэш** (hash) это короткий «отпечаток» шаблона пода. Поменял образ, поменялся хэш, и Deployment создаёт новый ReplicaSet и по шагам переводит поды на него. Старый остаётся с нулём подов для отката ([урок 5.7](07-probes-resources-rollouts.md)). Смена образа с `0.4.0` на `0.4.1` выглядит так (хэши придуманы):

```text
до:      RS notes-6d8c9b7f5 (0.4.0): 3 пода
         RS ...              (нет)
в ходе:  RS notes-6d8c9b7f5 (0.4.0): 2 пода   <- гасим по одному
         RS notes-7c54d8b9d (0.4.1): 2 пода   <- поднимаем по одному
после:   RS notes-6d8c9b7f5 (0.4.0): 0 подов  <- остался для отката
         RS notes-7c54d8b9d (0.4.1): 3 пода
```

> **Прикинь сам:** ты поменял `replicas: 3` на `5` и применил. Появится ли новый ReplicaSet?
{: .predict}

Нет: число копий не входит в шаблон, и прежний ReplicaSet просто добавит два пода. Новый рождается, когда меняется шаблон: образ, переменные, тома, метки пода.

> **Проверь понимание:** ты удалил ReplicaSet, которым владеет Deployment. Что будет?

<details markdown="1">
<summary>Ответ</summary>

Deployment создаст его заново, поды пересоздадутся. Управляют верхним объектом, а не тем, что он создаёт.

</details>

> **Главное:** Deployment владеет ReplicaSet, а тот подами, и новый образ означает новый ReplicaSet.
{: .key}

### Метки и селекторы: как объекты находят друг друга

Кому из объектов принадлежит под и куда слать трафик? Имена случайные, поэтому связь идёт по **меткам** (labels), парам `ключ: значение`. В курсе и во многих компаниях приложение подписывают `app.kubernetes.io/name: notes`.

Ключ состоит из **префикса** (`app.kubernetes.io`) и **имени** (`name`) через `/`. Префикс не даёт ключам разных авторов столкнуться: коротким `app` пользуется кто угодно. Этот общий договор называется **рекомендуемые метки** (recommended labels), их понимают Helm ([урок 5.9](09-helm.md)), панели мониторинга и другие инструменты:

| Ключ метки | Что означает | Пример |
|---|---|---|
| `app.kubernetes.io/name` | имя приложения | `notes` |
| `app.kubernetes.io/instance` | конкретная установка приложения | `notes-prod` |
| `app.kubernetes.io/version` | версия | `0.4.0` |
| `app.kubernetes.io/component` | роль части приложения | `api`, `database` |
| `app.kubernetes.io/part-of` | к какой большой системе относится | `notes-platform` |
| `app.kubernetes.io/managed-by` | чем управляется | `Helm` |

Нам нужна только `name`. Ключи без префикса (`version`, `tier`) тоже допустимы для своих нужд.

**Селектор** это условие «объекты с такой меткой». В Deployment два места должны совпадать:

```yaml
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: notes    # условие: искать поды с меткой app.kubernetes.io/name=notes
  template:
    metadata:
      labels:
        app.kubernetes.io/name: notes  # метка, которую получит каждый новый под
```

Если они не совпадают, ReplicaSet плодил бы поды, которых сам не видит. Поэтому API отклоняет такой манифест: ``` `selector` does not match template `labels` ```. А селектор существующего Deployment менять нельзя, только удалить и создать заново. Метки в `metadata` самого Deployment вешаются на Deployment, и селектор на них не смотрит.

```text
 под A: app.kubernetes.io/name=notes, version=0.4.0
 под B: app.kubernetes.io/name=notes, version=0.4.0
 под C: app.kubernetes.io/name=other
 
 селектор app.kubernetes.io/name=notes               -> A, B
 селектор app.kubernetes.io/name=notes,version=0.4.1 -> никого
```

Запятая значит «и». Позже по меткам поды найдёт Service ([урок 5.3](03-services-dns.md)).

> **Главное:** имя указывает на один объект, метка объединяет многие, а селектор Deployment обязан совпасть с метками шаблона.
{: .key}

### Как увидеть метки и отобрать по ним: show-labels и -l

Когда что-то не находится, первым делом смотрят метки: опечатка в одном символе ломает связь молча. `--show-labels` добавляет колонку `LABELS`, а `-l` (длинная форма `--selector`) показывает только подходящее под условие:

```text
$ kubectl -n notes get pods --show-labels
NAME                     READY   STATUS    RESTARTS   AGE   LABELS
notes-6d8c9b7f5-2k7pl    1/1     Running   0          5m    app.kubernetes.io/name=notes,pod-template-hash=6d8c9b7f5
notes-6d8c9b7f5-a1b2c    1/1     Running   0          5m    app.kubernetes.io/name=notes,pod-template-hash=6d8c9b7f5
notes-6d8c9b7f5-z3y4x    1/1     Running   0          5m    app.kubernetes.io/name=notes,pod-template-hash=6d8c9b7f5

$ kubectl -n notes get pods -l app.kubernetes.io/name=notes
```

Метку `pod-template-hash` Deployment дописывает сам, это тот же хэш, что в имени ReplicaSet. Вторая команда покажет те же три строки. В `-l` пишут `=`, а в манифесте двоеточие с пробелом: это одна метка в двух записях.

> **Прикинь сам:** в `-l` ты написал `name=notez` с опечаткой. Что выдаст `kubectl`?
{: .predict}

Не ошибку, а `No resources found in notes namespace`: под условие никто не подошёл.

> **Проверь понимание:** `-l app.kubernetes.io/name=notes` пишет `No resources found`, а без `-l` видно три пода. Что проверить?

<details markdown="1">
<summary>Ответ</summary>

Опечатку в ключе или значении: сравни с колонкой `LABELS` из `--show-labels`. А если и без `-l` пусто, проверь namespace: без `-n notes` команда может искать в `default`.

</details>

> **Главное:** `--show-labels` показывает реальные метки, `-l` отбирает по условию.
{: .key}

### Манифест Deployment построчно

Четыре верхних ключа ты знаешь из [урока 5.1](01-why-k8s-cluster.md). Теперь `spec` у Deployment (полный текст в практике):

```yaml
apiVersion: apps/v1          # у Deployment группа apps, версия v1
kind: Deployment
metadata:
  name: notes                # имя Deployment
  namespace: notes           # в каком namespace создать (из урока 5.1)
  labels:
    app.kubernetes.io/name: notes   # метка на самом Deployment
spec:
  replicas: 1                # сколько подов держать
  selector:                  # как ReplicaSet находит «свои» поды
    matchLabels:
      app.kubernetes.io/name: notes
  template:                  # шаблон пода: как выглядит каждая копия
    metadata:
      labels:
        app.kubernetes.io/name: notes  # метка подов (должна совпадать с селектором)
    spec:                    # spec самого ПОДА (не Deployment)
      containers:
        - name: notes
          image: ghcr.io/<github-user>/notes:0.4.0   # образ с фиксированным тегом
          ports:
            - containerPort: 8080     # на каком порту слушает приложение
          env:                        # переменные окружения контейнера
            - name: STORE
              value: "file"
```

`template` это под внутри Deployment, со своими `metadata` и `spec`. `containerPort` порт наружу не открывает, это пометка для читателя и инструментов. **Переменные окружения** (`env`) программа читает при старте: «Заметки» берут из них `STORE`, `NOTES_DATA`, `HOST`, `PORT` ([урок 1.8](../01-linux/08-systemd-editors.md)).

`kubectl apply -f файл` объявляет желаемое: нет объекта, создаст, есть, приведёт к файлу, и повторять можно сколько угодно (идемпотентность, idempotency). `kubectl create -f` только создаёт и падает с `AlreadyExists`. Перед `apply` полезны `kubectl diff -f файл` (что изменится: `-` убирается, `+` добавляется) и `kubectl apply --dry-run=server -f файл` (проверка на сервере без сохранения). Режим `client` проверяет на твоей стороне и не знает, что скажет сервер, например что namespace нет.

> **Прикинь сам:** сколько раз в манифесте встречается ключ `spec` и чем они различаются?
{: .predict}

Два: верхний про Deployment (реплики, селектор), вложенный в `template` про под (контейнеры, тома).

> **Главное:** файлы из git применяют через `apply`, а перед этим смотрят `diff`.
{: .key}

### Тома: почему данные в поде временные

Файловая система контейнера исчезает вместе с ним. Том задают в двух местах: в `volumes` пода (что за том) и в `volumeMounts` контейнера (куда подключить). `emptyDir` создаётся пустым при запуске пода на узле и исчезает вместе с подом. Перезапуск контейнера внутри того же пода файлы переживают. Ключ `sizeLimit` ограничивает размер: превысил, и под вытеснят.

«Заметки» пишут `/data/notes.txt`, и мы подключаем `emptyDir` в `/data`. Три реплики это три пода и **три отдельных `emptyDir`**. Заметка, записанная в одну реплику, не видна в двух других, и пользователи скажут «заметки то пропадают, то появляются». Лечится это общей базой в [уроке 5.5](05-storage-statefulset-postgres.md), а не числом реплик. Общий диск на три пода тоже не выход: обычный файл не рассчитан на запись из нескольких мест сразу.

> **Прикинь сам:** ты записал заметку через одну из трёх реплик. Увидишь ли её следующим запросом?
{: .predict}

Только если запрос попадёт в ту же реплику, примерно в одном случае из трёх.

Осторожно: реплики дают отказоустойчивость только приложению без состояния (stateless), которое ничего не хранит у себя.

> **Главное:** `emptyDir` живёт, пока жив под, и у каждой реплики он свой.
{: .key}

### Образы в kind и политика загрузки

Первый Deployment часто не запускается потому, что узел не может получить образ. Узлы kind это контейнеры со своим containerd, и образы твоего хоста они не видят. Путей два:

- образ лежит в реестре ghcr.io ([урок 4.7](../04-docker/07-images-registry.md)), и узлы скачивают его сами;
- ты копируешь локальный образ в узлы: `docker tag notes:0.4.0 ghcr.io/<github-user>/notes:0.4.0`, затем `kind load docker-image ghcr.io/<github-user>/notes:0.4.0 --name notes`. Имя обязано совпасть с `image` в манифесте. Проверка: `docker exec notes-control-plane crictl images | grep notes`.

Когда тянуть образ, решает `imagePullPolicy`:

| Значение | Что делает |
|---|---|
| `IfNotPresent` | Тянуть, только если образа нет на узле |
| `Always` | Проверять реестр при каждом запуске пода |
| `Never` | Брать только локальный, а если нет, ошибка |

Если поле не задано, для тега `latest` или без тега действует `Always`, для остальных `IfNotPresent`. Тег `latest` мы не используем: в разное время он указывает на разные образы, два пода могут запустить разный код, а откат невоспроизводим. Для полной точности есть digest (`image@sha256:...`), он указывает ровно на один образ.

Приватный образ узел без пароля не получит (`unauthorized`). Пароль кладут в Secret типа `docker-registry` ([урок 5.6](06-config-secrets.md)) и указывают в `imagePullSecrets`. Наш пакет `notes` публичный, но команду увидишь в разборе поломок.

> **Прикинь сам:** образ `notes:0.4.0` есть только в локальном Docker: без `kind load` и без публикации. Что покажет под?
{: .predict}

`ErrImagePull`, потом `ImagePullBackOff`: узел ищет образ в реестре, где его нет.

> **Главное:** узлы kind берут образ из реестра или из `kind load`, а тег всегда фиксированный.
{: .key}

### Что происходит между `kubectl apply` и работающим подом

Когда под не появился, надо понять, на каком шаге порвалась цепочка из [урока 5.1](01-why-k8s-cluster.md):

```mermaid
flowchart TD
    %% look cmd: A | watch: C D | ok: G
    A["1. kubectl apply<br>читает файл, отправляет в API"] --> B["2. API-сервер<br>проверяет формат и права, сохраняет в etcd"]
    B --> C["3. контроллер Deployment<br>создаёт ReplicaSet"]
    C --> D["4. контроллер ReplicaSet<br>0 подов из 3: создаёт 3 Pod без узла, Pending"]
    D --> E["5. планировщик<br>выбирает узел для каждого пода"]
    E --> F["6. kubelet на узле<br>containerd скачивает образ: ContainerCreating, запуск"]
    F --> G["7. kubelet<br>докладывает в API: Running"]
```

Увидеть это можно так: `kubectl -n notes get events --sort-by=.lastTimestamp -o wide` (колонки сокращены, имена у тебя другие):

```text
LAST SEEN  TYPE    REASON              OBJECT                        SOURCE                 MESSAGE
20s        Normal  ScalingReplicaSet   deployment/notes              deployment-controller  Scaled up replica set notes-6d8c9b7f5 from 0 to 3
20s        Normal  SuccessfulCreate    replicaset/notes-6d8c9b7f5    replicaset-controller  Created pod: notes-6d8c9b7f5-x2k7p
19s        Normal  Scheduled           pod/notes-6d8c9b7f5-x2k7p     default-scheduler      Successfully assigned notes/notes-6d8c9b7f5-x2k7p to notes-worker
19s        Normal  Pulling             pod/notes-6d8c9b7f5-x2k7p     kubelet                Pulling image "ghcr.io/<github-user>/notes:0.4.0"
18s        Normal  Pulled              pod/notes-6d8c9b7f5-x2k7p     kubelet                Successfully pulled image "ghcr.io/<github-user>/notes:0.4.0" in 1.2s
18s        Normal  Created             pod/notes-6d8c9b7f5-x2k7p     kubelet                Created container notes
18s        Normal  Started             pod/notes-6d8c9b7f5-x2k7p     kubelet                Started container notes
```

Колонка `SOURCE` (в `describe` это `From`) называет исполнителя. Нет строки `Scheduled`, под висит в `Pending`: дело в планировщике (обычно не хватает ресурсов на узлах). Под застрял в `ContainerCreating`: беда на узле, это образ или том. Если образ загружен через `kind load`, вместо двух строк про скачивание будет `Container image "..." already present on machine`.

> **Прикинь сам:** `apply` ответил `created` за долю секунды, а под запускается минуту. Почему?
{: .predict}

`apply` только кладёт запись в API-сервер. Остальное делают контроллеры, планировщик и kubelet уже после ответа. Дождаться помогает `kubectl rollout status`.

> **Главное:** по колонке `SOURCE` в событиях видно, на каком шаге остановка.
{: .key}

### YAML: отступы это структура

В YAML вложенность задают пробелы (табуляции запрещены), дефис начинает новый элемент списка, а первый ключ элемента пишется на той же строке.

```yaml
containers:            # ключ, значение которого список
  - name: notes        # первый элемент списка (дефис) и в нём ключ name
    image: notes:0.4.0 # тот же элемент: отступ выровнен с name, не с дефисом
    ports:
      - containerPort: 8080
```

Строка `image` выровнена с `name`, поэтому это ключ того же контейнера. Два дефиса на одном уровне это два контейнера. Строки, которые YAML может принять за число или логическое значение, берут в кавычки (`"0.4.0"`, `"file"`), а число `8080` пишут без них.

> **Прикинь сам:** ты сдвинул `image` на два пробела влево, к дефису. Что получится?
{: .predict}

Ошибка разбора `did not find expected '-' indicator`, до проверки схемы дело не дойдёт. Ловится заранее: `kubectl apply --dry-run=server -f файл` или `kubeconform`.

> **Главное:** отступ это структура, поэтому проверяй файл до выката.
{: .key}

### kubectl logs, exec и port-forward: как заглянуть в под

На узел по SSH ты не ходишь. Все три команды идут через API-сервер, а тот передаёт их kubelet нужного узла:

- `kubectl logs <под>` печатает вывод приложения. `--previous` показывает прошлый запуск упавшего контейнера, это главный инструмент при `CrashLoopBackOff`.
- `kubectl exec <под> -- команда` выполняет команду внутри контейнера, `--` отделяет её от флагов `kubectl`.
- `kubectl port-forward <под> 18080:8080` ведёт порт 18080 твоей машины в порт 8080 пода. Балансировки нет, это способ для отладки, а не для пользователей.

Вместо имени пода можно написать `deploy/notes`: `kubectl` выберет один из его подов, и логи тоже будут только из него.

> **Прикинь сам:** контейнер упал и перезапустился, `kubectl logs` пуст. Как увидеть причину?
{: .predict}

С флагом `--previous`: он покажет прошлый запуск.

Осторожно: логи лежат на узле и пропадают вместе с подом. Чтобы хранить дольше, их собирают в центральное хранилище ([тема 8](../08-observability/index.md)).

> **Главное:** `logs`, `exec` и `port-forward` идут через API-сервер к kubelet.
{: .key}

## Практика

Все команды выполняются из `~/notes`. Предполагается, что кластер из 5.1 запущен: `kubectl config current-context` должен вернуть `kind-notes`. Подставь свой логин GitHub вместо `<github-user>` (строчными буквами). Версии: kind v0.33.0, kubectl 1.37.1. Пакет `notes` в ghcr.io должен быть публичным ([урок 4.7](../04-docker/07-images-registry.md), Change visibility). Проверка: `docker logout ghcr.io && docker pull ghcr.io/<github-user>/notes:0.4.0`. Ответ `denied` значит, что под потом застрянет в `ImagePullBackOff`.

### Задание 1. Первый Deployment с одной репликой

Первый манифест перенеси из примера, подставив свой образ. Найди число реплик, метки пода и селектор Deployment: эти поля нужно понимать и менять в следующих заданиях. Остальные служебные поля можно сверять с образцом; результат здесь проверяется состоянием пода, доступностью приложения и восстановлением удалённого пода.

**Цель:** описать приложение манифестом и получить работающий под.

**Предскажи:** сколько объектов появится после `apply` одного Deployment (не считая самого Deployment) и как будут называться поды?

<details markdown="1">
<summary>Ответ</summary>

Появятся ReplicaSet (один) и под (один по числу реплик). Имя ReplicaSet: `notes-<хэш>`, имя пода: `notes-<хэш>-<5 символов>`.

</details>

**Шаги:**

1. Создай временный манифест (в проект он попадёт в задании 4 в окончательном виде). Команда `cat > файл <<'YAML'` записывает всё до строки `YAML` в файл.

```bash
export GH_USER="<твой-github-логин-строчными>"
mkdir -p ~/notes/k8s/base
cat > ~/notes/k8s/base/10-deployment.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes
  namespace: notes
  labels:
    app.kubernetes.io/name: notes
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: notes
  template:
    metadata:
      labels:
        app.kubernetes.io/name: notes
    spec:
      containers:
        - name: notes
          image: ghcr.io/<github-user>/notes:0.4.0
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
          env:
            - name: STORE
              value: "file"
            - name: NOTES_DATA
              value: "/data/notes.txt"
            - name: APP_VERSION
              value: "0.4.0"
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        - name: data
          emptyDir: {}
YAML
sed -i "s|<github-user>|$GH_USER|" ~/notes/k8s/base/10-deployment.yaml
```

Логин мы подставляем отдельно: `export GH_USER=...` задаёт переменную оболочки, а `sed -i "s|<github-user>|$GH_USER|"` заменяет в файле слово `<github-user>` на её значение (разделитель `|` выбран, чтобы не мешали косые черты в пути). На macOS `sed -i` требует аргумент: пиши `sed -i ''`.

Новое здесь: `imagePullPolicy: IfNotPresent` (см. теорию), `APP_VERSION` (версия, которую приложение показывает на `/`), `STORE=file` и `NOTES_DATA` (хранить заметки в файле, как в [уроке 4.4](../04-docker/04-sql-postgres-basics.md)), `emptyDir: {}` (пустые фигурные скобки значат «настроек нет»). Образ уже задаёт `HOST=0.0.0.0` и `PORT=8080`, поэтому их не указываем.

2. Проверь манифест сервером и примени. `rollout status` ждёт, пока выкатка закончится (`--timeout` ограничивает ожидание); `deploy/notes` это сокращённая запись «Deployment с именем notes»; `get deploy,rs,pods` выводит три типа объектов сразу; `-o wide` добавляет колонки.

```bash
cd ~/notes
kubectl apply --dry-run=server -f k8s/base/10-deployment.yaml
kubectl apply -f k8s/base/10-deployment.yaml
kubectl -n notes rollout status deploy/notes --timeout=120s
kubectl -n notes get deploy,rs,pods -o wide
```

**Что должно получиться:**

```text
deployment.apps/notes created (server dry run)
deployment.apps/notes created
Waiting for deployment "notes" rollout to finish: 0 of 1 updated replicas are available...
deployment "notes" successfully rolled out
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE   CONTAINERS   IMAGES
deployment.apps/notes   1/1     1            1           12s   notes        ghcr.io/<github-user>/notes:0.4.0

NAME                              DESIRED   CURRENT   READY   AGE
replicaset.apps/notes-6d8c9b7f5   1         1         1       12s

NAME                        READY   STATUS    RESTARTS   AGE   IP           NODE
pod/notes-6d8c9b7f5-x2k7p   1/1     Running   0          12s   10.244.1.3   notes-worker
```

Вывод сокращён по колонкам. Хэш, имена и IP у тебя будут другие, а вместо `<github-user>` твой логин.

**Как читать вывод:** для Deployment `READY 1/1` это «готово 1 из 1 нужных копий», `UP-TO-DATE` сколько копий уже на актуальном шаблоне, `AVAILABLE` сколько готово принимать запросы. Для ReplicaSet `DESIRED` желаемое, `CURRENT` существующее, `READY` готовое: три числа, которые должны сойтись. У пода `RESTARTS 0` показывает, сколько раз перезапускался контейнер (если растёт, это сигнал), `IP` это адрес пода в сети кластера (диапазон `10.244.0.0/16` в kind), `NODE` узел, куда его назначил планировщик. Строка `Waiting for deployment...` может не появиться, если под успел стартовать быстро.

**Объясни себе:**

- Откуда в имени пода два «хвоста» и что каждый означает?
- Почему в манифесте `emptyDir`, а не том Docker, как в Compose?
- Что такое `--dry-run=server` и чем он лучше `client`?

<details markdown="1">
<summary>Ответы</summary>

Первый хвост (`6d8c9b7f5`) это хэш шаблона пода от ReplicaSet, второй (`x2k7p`) случайные символы конкретного пода. В Compose том Docker привязан к хосту, а у Kubernetes под может оказаться на любом узле, поэтому в задании 1 мы берём временный `emptyDir`, а настоящие тома разберём в 5.5. `--dry-run=server` отправляет объект на сервер, и тот проверяет схему и права, ничего не сохраняя; `client` проверяет только то, что умеет `kubectl` сам.

</details>

**Типичные ошибки:**

- `error: the namespace from the provided object "notes" does not match the namespace "default". You must pass '--namespace=notes' to perform this operation.`: указан флаг `-n` с другим namespace. Убери `-n` (namespace уже в манифесте) или напиши `-n notes`.
- `Error from server (NotFound): namespaces "notes" not found`: не создан namespace из урока 5.1. Выполни `kubectl apply -f k8s/base/00-namespace.yaml`.
- `The Deployment "notes" is invalid: spec.selector: Required value`: забыт селектор или сломаны отступы в YAML. Проверь, что `selector` и `template` на одном уровне под `spec`.
- Под в `ErrImagePull` и `ImagePullBackOff` сразу после apply: в манифесте остался `<github-user>` или пакет на ghcr.io приватный (в `describe pod` будет `denied` или `unauthorized`). Проверь `grep image k8s/base/10-deployment.yaml` и видимость пакета в настройках GitHub (Package settings, Change visibility), потом повтори проверку `docker logout ghcr.io && docker pull ...` из начала практики.

### Задание 2. Заглянуть в под: логи, exec, port-forward

**Цель:** убедиться, что приложение отвечает, и научиться смотреть внутрь пода.

Разбор команд: `logs deploy/notes --tail=5` печатает последние 5 строк лога. `port-forward deploy/notes 18080:8080 &` открывает туннель `порт-на-твоей-машине:порт-в-поде`; `&` уводит команду в фон, чтобы вернулся приглашение; `sleep 2` даёт туннелю секунду-две подняться; `kill %1` останавливает первую фоновую задачу оболочки. `curl -sS` тихо ходит по адресу, но показывает ошибки; `-X POST -d '...'` отправляет POST с телом. Приложение принимает заметки только в JSON вида `{"text":"..."}`, иначе ответит 400. В `exec ... -- sh -c 'id -u; ls -l /data'` двойной дефис отделяет команду от флагов `kubectl`, `sh -c '...'` выполняет две команды подряд, `id -u` печатает номер пользователя, а `ls -l /data` показывает файлы каталога данных.

**Предскажи:** `port-forward` прокидывает порт с твоей машины в под. Что вернёт `curl http://127.0.0.1:18080/healthz` и пойдёт ли этот запрос через какой-либо балансировщик?

<details markdown="1">
<summary>Ответ</summary>

Ответ `ok` с кодом 200. Балансировщика нет: `kubectl` открывает туннель к API-серверу, а тот к конкретному поду. Service мы ещё не создавали (урок 5.3).

</details>

**Шаги:**

```bash
kubectl -n notes logs deploy/notes --tail=5
# туннель в фоне на порт 18080, чтобы не мешать другим сервисам на 8080
kubectl -n notes port-forward deploy/notes 18080:8080 &
sleep 2
curl -sS http://127.0.0.1:18080/healthz
curl -sS -X POST -d '{"text":"первая заметка"}' http://127.0.0.1:18080/notes
curl -sS http://127.0.0.1:18080/notes
kill %1
# зайти в контейнер и посмотреть пользователя и файл данных
kubectl -n notes exec deploy/notes -- sh -c 'id -u; ls -l /data'
```

**Что должно получиться:**

```text
2026-09-30 12:00:01,204 INFO started host=0.0.0.0 port=8080
Forwarding from 127.0.0.1:18080 -> 8080
Forwarding from [::1]:18080 -> 8080
ok
Handling connection for 18080
{"id": 1}
Handling connection for 18080
[{"id": 1, "text": "первая заметка", "created_at": "2026-09-30T12:00:20+00:00"}]
10001
total 4
-rw-r--r-- 1 notes notes 92 Sep 30 12:00 notes.txt
```

**Как читать вывод:** первая строка это лог приложения: время (в UTC, часовом поясе контейнера), уровень `INFO` и сообщение о старте на `0.0.0.0:8080`. Строки `Forwarding from` печатает `port-forward`: туннель поднят для IPv4 и IPv6, а `Handling connection for` появляется на каждый запрос. Ответ `ok` это `/healthz`, `{"id": 1}` ответ на запись заметки (код 201), а следующий вывод это список заметок в JSON: `created_at` время создания в UTC. `10001` это номер пользователя, под которым работает процесс. В `ls -l` владелец файла `notes` (имя пользователя uid 10001 из образа), а размер и время у тебя будут другими. Строки лога о самих запросах приложение пишет тоже, но `/healthz` и `/readyz` из лога скрыты намеренно.

**Объясни себе:**

- Почему `id -u` возвращает 10001, а не 0, и где это задано?
- Что будет с файлом `/data/notes.txt`, если удалить под?
- Откуда `kubectl logs` берёт текст, если под сам логи не хранит?

<details markdown="1">
<summary>Ответы</summary>

Пользователь 10001 задан в Dockerfile (`USER`, урок 4.2). Файл лежит в `emptyDir`, поэтому исчезнет вместе с подом. Логи контейнера лежат на узле, где он работает; `kubectl logs` просит API-сервер, тот просит kubelet этого узла, и kubelet отдаёт файл. Для `deploy/notes` `kubectl` просто выбирает один из подов.

</details>

**Типичные ошибки:**

- `error: unable to forward port because pod is not running. Current status=Pending`: под ещё не запущен. Дождись `rollout status`.
- `Unable to listen on port 18080: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:18080: bind: address already in use]`: порт занят прошлым туннелем. Найди и останови: `pkill -f 'port-forward'`.
- `{"error": "нужен JSON {\"text\": \"...\"}"}` в ответ на POST: тело отправлено не в JSON. Пиши `-d '{"text":"..."}'`.
- `error: Internal error occurred: error executing command in container: exec: "bash": executable file not found in $PATH`: в минимальных образах `bash` может не быть. Используй `sh`. В distroless-образах нет и `sh`: тогда подключи отладочный контейнер к работающему поду: `kubectl debug -it <под> --image=busybox:1.37 --target=notes` (подробно в [уроке 5.13](13-k8s-troubleshooting.md)).

> Нейросеть хорошо переписывает вывод `kubectl describe pod` человеческим языком. Но вставляй в неё только свой вывод без токенов и паролей, а совет «удалить и создать заново» проверяй: так теряется след поломки.
{: .ai}

### Задание 3. Самовосстановление и масштабирование

**Цель:** увидеть, как контроллеры возвращают желаемое состояние.

Помнишь ситуацию из начала урока, когда одна из трёх копий пропала? Здесь ты увидишь её в настоящем выводе: `Terminating` у удалённого пода, `ContainerCreating` у замены, а по колонке `AGE` видно, что новая копия совсем свежая.

Разбор команд: `scale --replicas=3` императивно меняет число копий. `POD=$(kubectl ... | head -1)` кладёт в переменную имя первого пода из списка (`-o name` печатает имена в виде `pod/notes-...`, `head -1` берёт первую строку). `delete "$POD" --wait=false` удаляет под и не ждёт завершения, чтобы ты успел увидеть `Terminating`. `get pods -w` (от watch) выводит изменения по мере появления, `--request-timeout=10s` сам оборвёт наблюдение через 10 секунд. `-o custom-columns=ИМЯ:путь` выводит свои колонки: `.metadata.ownerReferences[0].name` это имя первого владельца пода. `sed -n '/Events/,$p'` печатает часть вывода от строки со словом Events до конца.

**Предскажи:** ты удалишь под, у которого `replicas: 3`. Сколько подов будет через 2 секунды и будет ли у нового то же имя?

<details markdown="1">
<summary>Ответ</summary>

Снова 3 (один будет в статусе `ContainerCreating` или `Running`), плюс старый в `Terminating` некоторое время. Имя другое: суффикс случаен, IP тоже новый. Под одноразовый, ReplicaSet создаёт замену, а не воскрешает старый.

</details>

**Шаги:**

```bash
# масштабирование императивно (для опыта; в манифесте потом поправим)
kubectl -n notes scale deploy/notes --replicas=3
kubectl -n notes get pods -o wide
# удаляем один под и смотрим за событиями
POD=$(kubectl -n notes get pods -o name | head -1)
kubectl -n notes delete "$POD" --wait=false
kubectl -n notes get pods -w --request-timeout=10s
```

Останови `-w` по `Ctrl+C`, если он не завершился сам.

Затем посмотри, кто чем владеет:

```bash
kubectl -n notes get pod -o custom-columns=NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].name
kubectl -n notes describe deploy/notes | sed -n '/Events/,$p'
```

**Что должно получиться:**

```text
NAME                    READY   STATUS              RESTARTS   AGE
notes-6d8c9b7f5-x2k7p   1/1     Terminating         0          3m
notes-6d8c9b7f5-q9m4d   0/1     ContainerCreating   0          1s
notes-6d8c9b7f5-a1b2c   1/1     Running             0          40s
notes-6d8c9b7f5-z3y4x   1/1     Running             0          40s

NAME                    OWNER
notes-6d8c9b7f5-a1b2c   notes-6d8c9b7f5
notes-6d8c9b7f5-q9m4d   notes-6d8c9b7f5
notes-6d8c9b7f5-z3y4x   notes-6d8c9b7f5

Events:
  Type    Reason             Age   From                   Message
  ----    ------             ----  ----                   -------
  Normal  ScalingReplicaSet  1m    deployment-controller  Scaled up replica set notes-6d8c9b7f5 from 1 to 3
```

Имена и возраст у тебя будут другие; порядок строк в `get pods` тоже может отличаться.

**Как читать вывод:** в первой таблице виден весь путь замены: удаляемый под в `Terminating`, новый в `ContainerCreating` (образ уже на узле, поэтому создание быстрое), два нетронутых в `Running`. Второй вывод показывает, что у каждого пода владелец один и тот же ReplicaSet: по этому полю кластер понимает, чей под. Событие `ScalingReplicaSet` от `deployment-controller` подтверждает, что число копий менял именно контроллер Deployment, а не ты напрямую с подом.

**Объясни себе:**

- Почему на короткое время подов «больше» трёх (один `Terminating`)?
- Что вернёт ownerReferences у пода и как это связано со сборкой мусора при удалении Deployment?
- Что произойдёт с `kubectl scale`, если ты потом применишь манифест с `replicas: 1`?

<details markdown="1">
<summary>Ответы</summary>

Удаляемый под ещё завершается (до 30 секунд), а замену ReplicaSet создаёт сразу, поэтому в списке видны оба. `ownerReferences` указывает на ReplicaSet; при удалении Deployment кластер удаляет и его ReplicaSet, а затем поды, потому что у них пропал владелец. `apply` вернёт `replicas: 1`: желаемое состояние в файле главнее ручного `scale`.

</details>

**Типичные ошибки:**

- `Error from server (NotFound): pods "notes-..." not found`: под уже заменён, имя устарело. Возьми свежий из `get pods`.
- `error: unknown flag: --replica`: опечатка, флаг называется `--replicas`.

### Задание 4. Шаг проекта: Deployment `notes` на 3 реплики

**Цель:** зафиксировать окончательный манифест в проекте и выкатить его.

**Предскажи:** что покажет `kubectl diff -f k8s/base/10-deployment.yaml`, если ты уже вручную сделал `scale --replicas=3`, а в файле стоит `replicas: 3`?

<details markdown="1">
<summary>Ответ</summary>

Про `replicas` ничего: желаемое состояние совпало с живым. Но в файле поменялся том (`sizeLimit`), поэтому дифф покажет эту добавленную строку, и шаблон пода изменится: пройдёт выкатка. Если в файле остаётся `replicas: 1`, дифф покажет `-  replicas: 3` и `+  replicas: 1`. Служебные поля вроде `generation` тоже могут попасть в дифф.

</details>

**Шаги:**

1. Обнови `k8s/base/10-deployment.yaml` целиком (три реплики, ограничение на данные `sizeLimit`, значение `64Mi` это 64 мебибайта):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes
  namespace: notes
  labels:
    app.kubernetes.io/name: notes
spec:
  replicas: 3
  selector:
    matchLabels:
      app.kubernetes.io/name: notes
  template:
    metadata:
      labels:
        app.kubernetes.io/name: notes
    spec:
      containers:
        - name: notes
          image: ghcr.io/<github-user>/notes:0.4.0
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
          env:
            - name: STORE
              value: "file"
            - name: NOTES_DATA
              value: "/data/notes.txt"
            - name: APP_VERSION
              value: "0.4.0"
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        # данные эфемерны: живут, пока жив под (долг, закроется в 5.5)
        - name: data
          emptyDir:
            sizeLimit: 64Mi
```

Не забудь снова заменить `<github-user>` на логин (`sed` из задания 1). Изменился шаблон пода (добавился `sizeLimit`), поэтому Deployment создаст новый ReplicaSet и заменит поды: старые заметки пропадут.

2. Посмотри дифф, примени и проверь. `kubectl diff` завершается с кодом 1, если различия есть: это не ошибка. `get rs` покажет оба ReplicaSet: старый с нулём подов (запас для отката) и новый.

```bash
kubectl diff -f k8s/base/10-deployment.yaml
kubectl apply -f k8s/base/10-deployment.yaml
kubectl -n notes rollout status deploy/notes
kubectl -n notes get deploy notes
kubectl -n notes get rs,pods -o wide
```

3. Проверь, что у каждой реплики свои данные. Сначала запиши одну заметку (`port-forward` попадёт в какой-то один под), потом посчитай строки в файле каждого пода. В цикле `for p in $(...)` переменная `p` по очереди принимает имя пода; `wc -l < файл` считает строки; `{ ...; } 2>/dev/null || echo 0` печатает 0, если файла ещё нет (в поде, куда заметок не попало):

```bash
kubectl -n notes port-forward deploy/notes 18080:8080 &
sleep 2
curl -sS -X POST -d '{"text":"заметка для одного пода"}' http://127.0.0.1:18080/notes
kill %1
for p in $(kubectl -n notes get pods -o name); do
  echo -n "$p: "
  kubectl -n notes exec "$p" -- sh -c '{ wc -l < /data/notes.txt; } 2>/dev/null || echo 0'
done
```

4. Зафиксируй в git:

```bash
git add k8s/base/10-deployment.yaml
git commit -m "k8s: Deployment notes, 3 реплики, emptyDir"
```

**Что должно получиться:**

```text
deployment.apps/notes configured
deployment "notes" successfully rolled out
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   3/3     3            3            9m
{"id": 1}
pod/notes-7c54d8b9d-4hq2v: 0
pod/notes-7c54d8b9d-m8x5r: 1
pod/notes-7c54d8b9d-t6w9z: 0
```

Три пода `Running` на рабочих узлах. Хэши и то, какой из подов получил заметку, у тебя будут другими: важно, что строка больше нуля только в одном.

**Как читать вывод:** `configured` значит, что объект существовал и `apply` изменил его. `3/3` и `UP-TO-DATE 3` говорят, что все три копии на новом шаблоне. Счётчики строк 0, 1, 0 показывают главный урок задания: каждая реплика хранит заметку в своём `emptyDir`, поэтому три копии это три разные базы. Решается это общим хранилищем в 5.5.

**Объясни себе:**

- Почему при трёх репликах и файловом хранилище «заметки то есть, то нет» и какой объект в 5.3-5.5 это исправит?
- Что изменится в данных, если удалить один под?
- Почему нельзя просто поставить `replicas: 3` и считать приложение отказоустойчивым?

<details markdown="1">
<summary>Ответы</summary>

У каждой реплики свой `emptyDir`, а запрос попадает в любую из них. Это исправит общая база (5.5), к которой ходят все реплики. При удалении пода пропадут заметки, которые лежали только в нём. Три копии приложения, которое хранит данные у себя, это три разные базы, а не запас надёжности.

</details>

**Типичные ошибки:**

- `The Deployment "notes" is invalid: spec.selector: Invalid value: ... field is immutable`: ты изменил `matchLabels` у существующего Deployment. Селектор менять нельзя: удали Deployment (`kubectl delete -f ...`) и создай заново.
- `Error from server (BadRequest): error when creating "k8s/base/10-deployment.yaml": Deployment in version "v1" cannot be handled as a Deployment: ... unknown field`: опечатка в имени поля. Проверь его через `kubectl explain deploy.spec.template.spec.containers`.

## Сломай и почини

Скачай скрипт поломки и запусти один сценарий (1, 2 или 3). Скрипт не читай: ломай, диагностируй, чини. Он работает без `sudo`, берёт твой `k8s/base/10-deployment.yaml`, применяет испорченную копию к Deployment `notes` (сам файл в проекте не меняется) и требует, чтобы задание 4 было выполнено.

```bash
curl -fsSL -o /tmp/break-5.2.sh https://raw.githubusercontent.com/distinguished-sre/learning/f832f95a417e388488a2a2e6832215e8ed474b62/devops/project/notes/break/5.2/break.sh
# сверяем отпечаток: скрипт не подменён
echo "7c678e348ee265bed53d490bb4ab0a30ba5e704f042e4a22b23a253e83f4bac0  /tmp/break-5.2.sh" | sha256sum -c -
bash /tmp/break-5.2.sh 1    # или 2, или 3
kubectl -n notes get pods
```

Вернуть рабочее состояние: `bash /tmp/break-5.2.sh fix` (безопасно запускать повторно).

### Симптом

Ты выкатил новую версию, а `kubectl -n notes get pods` показывает часть подов не в `Running`. Возможные картины (по одной за запуск): `ErrImagePull` и `ImagePullBackOff`, `CrashLoopBackOff` (перезапуски растут), либо `Pending` без узла. Старые поды при этом продолжают работать (выкатка идёт постепенно и останавливается на новом поде), но обновление не завершается: `rollout status` ждёт и не дожидается. Через `progressDeadlineSeconds` (по умолчанию 600 секунд) условие `Progressing` станет `False`.

На проде первым делом откатывают: `kubectl -n notes rollout undo deploy/notes` и проверяют `kubectl -n notes rollout status deploy/notes`. Только после этого разбираются в причине.

### Гипотезы

1. Образ не найден или недоступен: опечатка в теге, нет прав на приватный образ.
2. Контейнер стартует и сразу падает: неверная команда, ошибка конфигурации.
3. Под не может быть размещён: запрошено больше ресурсов, чем есть на узлах.

### Проверки

Всегда начинай с событий и с точной причины, а не с догадок. `<имя>` замени именем проблемного пода из `get pods`. `logs --previous` показывает логи упавшего запуска, `get events --sort-by=.lastTimestamp | tail -10` десять самых свежих событий по времени, `describe nodes | grep -A6 'Allocated resources'` сколько ресурсов узлов уже занято запросами.

```bash
kubectl -n notes get pods
kubectl -n notes describe pod "<имя>" | sed -n '/Events/,$p'
kubectl -n notes logs <имя> --previous      # логи упавшего запуска
kubectl -n notes get events --sort-by=.lastTimestamp | tail -10
kubectl describe nodes | grep -A6 'Allocated resources'
```

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**1. ImagePullBackOff (опечатка в теге).** В `describe` в событиях: `Failed to pull image "ghcr.io/<user>/notes:0.4.O": ... manifest unknown` или `not found`. Кластер пытается снова с нарастающей паузой, отсюда `BackOff`. Это не «упало приложение», образа просто нет. Причины бывают такие: опечатка в теге или имени, образ не опубликован, приватный реестр без `imagePullSecrets` (текст `unauthorized` или `denied`), лимит запросов реестра. Исправление: `kubectl -n notes set image deploy/notes notes=ghcr.io/<github-user>/notes:0.4.0` (и поправить файл, чтобы git совпадал с кластером). Для приватного образа:

```bash
kubectl -n notes create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io --docker-username=<github-user> \
  --docker-password="$GHCR_TOKEN"
```

Токен (`read:packages`, только чтение пакетов, не пароль от аккаунта) подгружай в переменную из файла через `source`, а не пиши в команде: значение в аргументе остаётся в истории shell и видно в `ps`. И в шаблоне пода `imagePullSecrets: [{name: ghcr-pull}]`.

**2. CrashLoopBackOff.** Статус означает: контейнер запускается, завершается с ошибкой, кластер перезапускает его с растущей паузой (10, 20, 40 секунд, потолок 5 минут). `kubectl logs` покажет уже новый пустой запуск, поэтому нужен `--previous`: там будет `ошибка: PORT должен быть числом`. В `describe` смотри `Last State: Terminated`, `Exit Code`: 1 или 2 (ошибка приложения, например неверная переменная, у нас 2), 127 (команда не найдена), 137 (убит, SIGKILL, часто из-за памяти). Исправление: вернуть корректные `command` и `env` в манифесте и применить его.

**3. Pending (слишком большие requests).** В `describe`: `0/3 nodes are available: 1 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }, 2 Insufficient cpu` (или `Insufficient memory`; узел control-plane отсекает taint, поэтому «не хватает» у двух рабочих). Планировщик (scheduler) не нашёл узел, где хватит запрошенных ресурсов; `requests` это гарантия при размещении, а не фактическое потребление. Исправление: уменьшить `resources.requests` до разумных (для «Заметок» 50m и 64Mi, подробнее в 5.7) и применить.

Общий вывод: не гадай по `STATUS`, читай `Events` и `--previous`.

</details>

После починки проверь `kubectl -n notes rollout status deploy/notes`. Проще всего вернуть исходное состояние скриптом (`fix`) или заново применить файл: `kubectl apply -f k8s/base/10-deployment.yaml`.

## ИИ в помощь

Нейросеть хорошо объясняет статусы подов и ошибки в YAML, но не видит твой кластер и может предложить устаревший формат манифеста. Общие правила: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** разобрать статус пода и события.

```text
Я учу Kubernetes. Под в статусе <вставь STATUS и RESTARTS из kubectl get pods>.
Вот хвост kubectl describe pod (блок Events): <вставь строки>.
Объясни, какой компонент (планировщик, kubelet, containerd) написал каждую строку, на каком шаге
цепочки apply остановка и что проверить. Дай список из трёх команд от самой дешёвой.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей статусов из теории и колонкой `SOURCE` (в `describe` это `From`) в событиях. Типичная ошибка: нейросеть советует «пересоздать кластер» или путает `ImagePullBackOff` (образ не скачан) с `CrashLoopBackOff` (процесс падает).

**Задача:** найти ошибку в манифесте Deployment.

```text
Вот манифест Deployment, kubectl apply отвечает: <вставь текст ошибки>.
<вставь манифест>
Найди ошибку, объясни, что в YAML не так (отступ, селектор, метки шаблона), и покажи исправленный
фрагмент. Не меняй имена и образ.
```
{: .wrap}

**Проверь ответ:** примени исправление с `kubectl apply --dry-run=server -f` и проверь, что селектор совпадает с метками в `template`. Типичная ошибка: нейросеть переписывает манифест целиком и подставляет тег `latest` или другое имя образа.

**Задача:** составить манифест с нуля.

```text
Напиши манифест Deployment: имя notes, namespace notes, 3 реплики, образ ghcr.io/<github-user>/notes:0.4.0,
порт 8080, том emptyDir в /data. Добавь рекомендуемые метки app.kubernetes.io и комментарии на русском.
```
{: .wrap}

**Проверь ответ:** сравни с `k8s/base/10-deployment.yaml` из задания 4 и убедись, что `selector.matchLabels` совпадает с метками в `template`, а тег не `latest`.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Под (Pod) | Обёртка вокруг одного или нескольких контейнеров: один узел, один IP, общие тома |
| Sidecar | Второй контейнер в поде, который работает рядом с основным (логи, прокси) |
| Init-контейнер | Контейнер, который отрабатывает и завершается до старта основных |
| Контроллер (controller) | Объект, который следит за состоянием и поддерживает желаемое |
| ReplicaSet | Контроллер, который держит заданное число одинаковых подов |
| Deployment | Контроллер над ReplicaSet: обновления и откаты |
| Реплика (replica) | Одна из одинаковых копий приложения (один под) |
| Шаблон пода (template) | Описание пода внутри Deployment: как выглядит каждая копия |
| Селектор (selector) | Условие по меткам: какие объекты «свои» |
| Метка (label) | Пара `ключ: значение` на объекте |
| Префикс ключа метки | Часть до `/` (`app.kubernetes.io`): не даёт ключам разных авторов столкнуться |
| Рекомендуемые метки | Общий договор об именах меток (`app.kubernetes.io/name`, `instance`, `version`, `component`, `part-of`, `managed-by`): их понимают Helm и другие инструменты |
| `app.kubernetes.io/name` | Метка с именем приложения; в курсе везде `notes` |
| Хэш в имени | Отпечаток шаблона пода; меняется, когда шаблон меняется |
| `ownerReferences` | Поле «мой владелец» у объекта |
| Фаза (`phase`) | Крупный этап жизни пода: Pending, Running и т.д. |
| `ImagePullBackOff` | Образ не скачивается, кластер повторяет попытки с паузой |
| `CrashLoopBackOff` | Контейнер стартует и падает, перезапуски с растущей паузой |
| `Terminating` | Под удаляется |
| `terminationGracePeriodSeconds` | Пауза (по умолчанию 30 с) между SIGTERM и SIGKILL |
| `emptyDir` | Пустая папка, которая живёт, пока жив под |
| `imagePullPolicy` | Правило: когда скачивать образ (`IfNotPresent`, `Always`, `Never`) |
| Переменная окружения (env) | Пара «имя = значение», которую программа читает при старте |
| `kubectl apply` | Привести объект к описанию в файле (повторяем сколько угодно) |
| `kubectl port-forward` | Туннель с порта твоей машины в порт пода |
| Идемпотентность | Повторный запуск не меняет результат |
| Stateless | Приложение без собственного состояния: любую копию можно заменить |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- Ответы приложения (`/healthz`, `POST` и `GET /notes`, строка `started`, ошибка при `PORT=abc` с кодом выхода 2, ответ 400 на тело не в JSON) получены запуском `project/notes/versions/v4.py` (`STORE=file`) на Mac автора; Python там 3.9.6, в образе будет 3.13. Формат вывода `kubectl` взят из текущей редакции урока и знания версий, на кластере не прогонялся.
- Манифест `10-deployment.yaml` (обе редакции) и испорченные копии из `break.sh` проверены `kubeconform -strict`; сам `break.sh` проверен `shellcheck` и прогоном с подменённым `kubectl`, в живом кластере не запускался.
- Команда `{ wc -l < файл; } 2>/dev/null || echo 0` проверена в контейнере `alpine:3.22`.
- kind: v0.33.0
- kubectl: 1.37.1
- Kubernetes (образ узла `kindest/node` из 5.1): 1.36.4
- Образ приложения: `ghcr.io/<github-user>/notes:0.4.0` (app v4)
- Python в образе: 3.13 (`python:3.13-slim`)
- busybox: 1.37 (в примере пода с двумя контейнерами, не применялся)

## Итог урока: ты умеешь

- [ ] умею описать Deployment манифестом и применить его через `kubectl apply`
- [ ] умею объяснить цепочку Deployment, ReplicaSet, Pod и роль меток и селекторов
- [ ] умею смотреть логи, заходить в контейнер и открывать доступ через `port-forward`
- [ ] умею показать самовосстановление: удалить под и масштабировать через `scale`
- [ ] умею объяснить, что происходит с подом при удалении (SIGTERM, 30 секунд, SIGKILL)
- [ ] умею отличить `ImagePullBackOff`, `CrashLoopBackOff` и `Pending` по событиям и `--previous`
- [ ] умею объяснить `imagePullPolicy` и почему локальный образ в kind нужно загружать под тем же именем, что в манифесте
- [ ] умею объяснить, почему тег `latest` не используем, а `emptyDir` эфемерен

**Дальше:** [Урок 5.3: Service и DNS кластера](03-services-dns.md)
