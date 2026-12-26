---
layout: lesson
title: "GitOps: Flux разворачивает «Заметки» из git"
topic: 9
lesson: "9.3"
time: "3.5 ч"
---

## Зачем это нужно

Пока ты катишь релизы командой `helm upgrade` ([урок 5.9](../05-kubernetes/09-helm.md)) со своего ноутбука, у «продакшена» (боевого кластера с настоящими пользователями) нет источника правды, всё держится на твоей памяти и истории shell. Коллега не знает, что и когда выкатили, а права на кластер нужны каждому, кто выкатывает.

Вот как это выглядит. В git записано две копии приложения, а кто-то в кластере выполнил одну команду:

```text
$ kubectl scale deploy/notes -n notes --replicas=5
deployment.apps/notes scaled
```

Теперь копий пять, в git по-прежнему две, и из кластера не узнать, кто, когда и зачем это поменял. Такое расхождение называется дрейфом.

С этим помогает GitOps, когда git становится единственным источником желаемого состояния. Желаемое состояние (какие приложения, сколько реплик, какие версии) лежит в репозитории, а агент, небольшая программа внутри кластера, сам подтягивает описание и приводит кластер в соответствие. Деплой тогда это слияние в ветку `main` ([урок 3.2](../03-git-ci/02-remotes-workflow.md)), а откат это `git revert` (коммит, отменяющий другой коммит без стирания истории).

Мы возьмём агента **Flux**: это готовый набор программ, тебе остаётся показать ему репозиторий. Шаг проекта: «Заметки» разворачиваются на новом кластере `notes` из репозитория `notes-gitops` через Flux, без ручных `helm install`.

## Что нужно знать

- [Урок 3.2: удалённые репозитории и Pull Request](../03-git-ci/02-remotes-workflow.md): push, revert, PR в `main`.
- [Урок 3.3: GitHub Actions](../03-git-ci/03-actions-ci.md): CI-пайплайн, который сейчас деплоит «толчком».
- [Урок 4.7: образы и реестр ghcr.io](../04-docker/07-images-registry.md): образ `notes:0.7.0` и ghcr.io.
- [Урок 5.1: кластер kind](../05-kubernetes/01-why-k8s-cluster.md): `kind/kind.yaml`, контекст `kind-notes`.
- [Урок 5.4: Gateway API](../05-kubernetes/04-ingress-gateway.md): Envoy Gateway, Gateway `notes-gw`.
- [Урок 5.9: Helm](../05-kubernetes/09-helm.md): чарт `helm/notes`, values, релиз.
- [Урок 5.10: Kustomize](../05-kubernetes/10-kustomize.md): файл `kustomization.yaml` (список YAML-файлов, которые Kustomize собирает в один набор).
- [Урок 9.1: Vault](01-secrets-problem-vault.md): `scripts/seed-vault.sh`.
- [Урок 9.2: Vault и External Secrets Operator](02-vault-k8s-eso.md): `ExternalSecret`, `ClusterSecretStore`.

## Картина целиком

Представь склад, где работает кладовщик. У начальника есть **журнал заказов** (тетрадь): там записано, что должно лежать на каких полках. Раньше начальник сам ходил по складу и расставлял коробки. Теперь у него есть кладовщик, который каждые пять минут открывает тетрадь, идёт по полкам и сверяет. Если в тетради появилась новая строка, он добавляет коробку. Если кто-то ночью поставил лишнюю коробку, он убирает её. Начальник больше не ходит по складу, он только пишет в тетрадь. А тетрадь хранится в сейфе с историей всех записей: кто, когда и что дописал.

Тетрадь это репозиторий git, кладовщик это Flux, склад это кластер. Сверить тетрадь с полками и исправить разницу в мире Flux называется **reconcile** (сверка). Лишняя коробка, поставленная руками, это **drift** (дрейф: расхождение, возникшее не через тетрадь). Убрать коробки, которых в тетради больше нет, это **prune** (подрезать). Аналогия ломается в одном: кладовщик слепо доверяет тетради и аккуратно расставит по полкам даже ошибку, поэтому перед записью в `main` нужна проверка.

```mermaid
flowchart LR
    Y["Ты: PR и merge<br>(изменил описание)"] -->|"git push"| R[("GitHub: notes-gitops<br>ветка main")]
    subgraph K["кластер kind-notes, namespace flux-system"]
        SC["source-controller<br>скачивает"]
        KC["kustomize-controller<br>применяет"]
        HC["helm-controller<br>ставит чарты"]
    end
    SC -->|"каждые 1-10 минут:<br>что нового в git?"| R
    SC --> KC --> HC
    KC --> W["Deployment, Gateway,<br>ExternalSecret"]
    HC --> W
```

В кластер ты не ходишь: Flux сам забирает изменения из git и сверяет с ними кластер.

Два слова про доставку. **Push** (толкнуть): ты сам отправляешь изменение в кластер. **Pull** (потянуть): агент сам приходит и забирает изменения. Flux работает по второй схеме. Контроллер на схеме это программа-цикл, которая следит за объектами своего вида ([урок 9.2](02-vault-k8s-eso.md)).

## Теория

### Зачем нужен GitOps: что не так с ручными деплоями

Ночью упал сервис, ты поправил его через `kubectl edit` (открыть объект кластера в редакторе), а утром обычная выкатка вернула старое значение, и сервис упал снова. Новый коллега спрашивает, какая версия на проде и кто её ставил, а ответа в одном месте нет. Кластер потеряли, и чтобы собрать новый, надо вспомнить все команды, которые кто-то когда-то запускал.

Причина общая: желаемое состояние нигде не записано. GitOps ставит правило: **желаемое состояние всей системы описано в git, и только оттуда попадает в кластер**. Тогда история изменений это `git log`, проверка это pull request, откат это `git revert`, а восстановление после аварии это «новый кластер, тот же репозиторий».

Манифесты, которые лежат в git, но применяются руками, это ещё не GitOps. Суть в том, что кластер **сам** следует за git.

> **Главное:** GitOps это когда желаемое состояние лежит в git и кластер сам за ним следует, а ручные правки не переживают следующую сверку.
{: .key}

### Декларативный и императивный подход

**Императивный** (imperative) подход это последовательность команд: «создай Deployment, увеличь реплики, поменяй образ». Итог зависит от того, что было раньше, и повторное «создай» упадёт.

**Декларативный** (declarative) это описание итога: «должен существовать Deployment `notes`, три реплики, образ `0.7.0`». Как этого достичь, решает система, и применять описание можно сколько угодно раз с тем же результатом (идемпотентность, [урок 9.1](01-secrets-problem-vault.md)). Это как заказать борщ, а не диктовать повару рецепт по шагам.

Kubernetes уже декларативный. GitOps добавляет одно: YAML лежит в git, и применяет его не человек, а агент.

> **Главное:** декларативное описание говорит «что должно быть» и применяется сколько угодно раз с одним результатом.
{: .key}

### Push и pull: кто стучится в кластер

В модели **push** CI-пайплайн ([урок 3.3](../03-git-ci/03-actions-ci.md)) после сборки сам делает `kubectl apply` или `helm upgrade`. Для этого у CI лежит kubeconfig (адрес и учётные данные кластера) с правами на запись, и API-сервер должен быть ему доступен. Ручную правку пайплайн не заметит до следующего запуска.

В модели **pull** агент внутри кластера сам следит за репозиторием. Ему нужно только чтение git, API-сервер открывать наружу не надо, а расхождения он замечает постоянно. Целью атаки становится запись в `main`: кто может слить коммит, тот меняет кластер. Поэтому с pull идут защита ветки, `CODEOWNERS` (кто обязан ревьюить какие пути) и подписанные коммиты.

```mermaid
flowchart LR
    subgraph PUSH["push: обычный CI/CD"]
        CI["CI снаружи"] -->|"kubeconfig:<br>права на запись"| C1["Кластер"]
    end
    subgraph PULL["pull: GitOps"]
        A["Агент внутри кластера"] -->|"только чтение"| G["Репозиторий git"]
    end
```

В push утечка секрета CI часто равна доступу к проду, а в pull снаружи нужен лишь доступ на чтение git. Но и pull не защищает от всего, поэтому защищай ветку, включай проверку подписи коммитов (`verify` в `GitRepository`) и ограничивай права самого Flux через `serviceAccountName` в `Kustomization`.

Четыре правила GitOps:

1. Желаемое состояние описано декларативно (манифесты, чарты, values).
2. Оно версионировано: история в git, кто и что изменил видно в `git log`.
3. Агент сам забирает изменения (pull), а не получает их снаружи.
4. Агент постоянно сверяет факт с описанием (reconcile) и возвращает дрейф (drift, расхождение).

> **Главное:** в pull агент внутри кластера сам читает git, поэтому снаружи нужен только доступ на чтение.
{: .key}

### Из чего состоит Flux: контроллеры и их объекты

**Flux** (v2.9.5) разделён на несколько контроллеров, у каждого свой кусок работы.

| Контроллер | Что делает | Его объекты |
|---|---|---|
| source-controller | скачивает источники и хранит их копию (артефакт) | `GitRepository`, `HelmRepository`, `OCIRepository` |
| kustomize-controller | применяет манифесты из источника | `Kustomization` |
| helm-controller | ставит и обновляет Helm-релизы | `HelmRelease` |
| notification-controller | шлёт события в Slack, Telegram, webhook | `Provider`, `Alert` |

Есть ещё автоматическое обновление образов (image-reflector следит за новыми тегами в реестре, image-automation сам коммитит новый тег в git). В курсе только обзор.

**Цепочка.** Один объект ссылается на другой:

```mermaid
flowchart LR
    GR["GitRepository flux-system<br>url: github.com/логин/notes-gitops<br>branch: main, interval: 1m<br>(source-controller)"]
    KU["Kustomization apps<br>sourceRef: flux-system<br>path: ./apps/notes, interval: 10m<br>(kustomize-controller)"]
    HR["HelmRelease notes<br>chart: notes 0.4.0<br>values: replicaCount 3<br>(helm-controller)"]
    KU -->|"берёт файлы из"| GR
    KU -->|"применяет файлы из пути"| HR
```

Ты слил в `main` PR с `replicaCount: 4`. source-controller раз в `interval` спрашивает GitHub о последнем коммите, замечает новый и скачивает репозиторий. kustomize-controller видит новую ревизию и применяет файлы из `path` (`./apps/notes`), среди них изменившийся `HelmRelease`. helm-controller делает `helm upgrade`, и Kubernetes создаёт недостающую реплику.

**Не путай два разных `Kustomization`.** У Flux это объект `kustomize.toolkit.fluxcd.io/v1` со смыслом «применить вот этот путь из git». Файл `kustomization.yaml` из [урока 5.10](../05-kubernetes/10-kustomize.md) просто собирает YAML-файлы в набор. Первый указывает на каталог, где лежит второй.

> **Главное:** каждый контроллер Flux отвечает за свой кусок: source скачивает, kustomize применяет, helm ставит релизы.
{: .key}

### Reconcile, prune и drift

Применить манифест один раз мало: кто-то поправит ресурс руками, и кластер разойдётся с git. **Reconcile** повторяет цикл «взять желаемое из git, сравнить с фактом, исправить» по таймеру (`interval`) и при новом коммите, как термостат, который держит заданные градусы.

- **Drift** это расхождение, возникшее не через git: ручная правка, ручное удаление.
- **Prune** это удаление из кластера того, чего больше нет в git. Включается флагом `prune: true` у `Kustomization`, иначе в кластере копится мусор.

Ресурсы из `Kustomization` возвращает kustomize-controller при каждой сверке. У `HelmRelease` для этого свой режим `driftDetection`: с ним helm-controller откатывает ручные правки ресурсов релиза.

Помнишь ручную правку из начала урока? Вот что с ней происходит под присмотром Flux (числа в этом примере другие).

```text
 t=0:00   в git replicaCount: 4     кластер: 4 реплики     всё совпадает
 t=0:10   kubectl scale --replicas=10                     кластер: 10 (дрейф!)
 t=0:10+  helm-controller: «факт (10) не равен git (4)»
 t=~1-2м  helm-controller возвращает 4                     кластер: 4
```

Значит, `kubectl edit` и `kubectl scale` на управляемом ресурсе бесполезны (для релиза Helm это так при включённом `driftDetection`): правку затрёт сверка. Хочешь изменить прод, меняй git.

Осторожно: `prune: true` может удалить данные, если убрать из git PVC (запрос на постоянный диск) или базу. Важным ресурсам ставят аннотацию `kustomize.toolkit.fluxcd.io/prune: disabled`.

> **Главное:** reconcile сверяет git и кластер, drift это расхождение вне git, prune удаляет пропавшее из git.
{: .key}

> **Проверь понимание:** что произойдёт с Deployment, если удалить его YAML из git, а `prune` выключен?

<details markdown="1">
<summary>Ответ</summary>

Ничего: Deployment продолжит работать, но Flux им больше не управляет. Так появляются «призрачные» ресурсы. С `prune: true` он был бы удалён.

</details>

### Порядок и зависимости: dependsOn и wait

Некоторые ресурсы нельзя создать раньше других: `ExternalSecret` до установки ESO, `Gateway` до установки Gateway API. Без их CRD придёт ошибка `no matches for kind` («такого вида объектов кластер не знает»). Flux повторит попытку, но сойдётся всё через минуты и с шумом в алертах.

Поэтому платформу делят на три слоя, каждый это отдельный Flux `Kustomization`, и следующий ждёт предыдущий через `dependsOn`:

```mermaid
flowchart LR
    I["infrastructure<br>контроллеры и операторы:<br>Envoy Gateway, ESO, Vault<br>dependsOn: нет"] --> C["infrastructure-config<br>ресурсы, которым нужны CRD:<br>Gateway, ClusterSecretStore<br>dependsOn: infrastructure"] --> A["apps<br>приложение notes (HelmRelease)<br>dependsOn: infrastructure-config"]
```

- `dependsOn` ждёт у зависимости статуса `Ready=True`, а не просто «применено».
- `wait: true` у слоя, которого ждут, делает его `Ready` только тогда, когда **ресурсы реально готовы** (поды запущены, релизы установлены). Без `wait` он готов сразу после применения манифестов. Ресурс, который сам готовым не станет (запечатанный Vault), из ожидания исключают, иначе зависимые слои зависнут.

На чистом кластере `infrastructure` несколько минут ставит Envoy Gateway, а `infrastructure-config` пишет `dependency 'flux-system/infrastructure' is not ready` и ждёт. Когда зависимость станет `Ready`, CRD уже есть, и `Gateway` применится.

`dependsOn` задаёт порядок только между Flux `Kustomization`. Внутри одного каталога порядок не гарантирован, поэтому зависимые ресурсы разносят по слоям.

> **Главное:** порядок между слоями задаёт `dependsOn`, а `wait` делает слой готовым только когда ресурсы реально работают.
{: .key}

### HelmRelease: как Helm живёт внутри Flux

В [уроке 5.9](../05-kubernetes/09-helm.md) ты ставил чарты руками. В GitOps нужно описание «поставь этот чарт такой версии с такими values», это и есть `HelmRelease`.

Два объекта:

- `HelmRepository`: откуда брать чарты (адрес репозитория; для чартов из OCI-реестра `type: oci`). OCI-реестр это то же хранилище, что и для образов контейнеров ([урок 4.7](../04-docker/07-images-registry.md)), но для чартов.
- `HelmRelease`: какой чарт (имя и версия), в какой namespace, с какими values.

Внутри helm-controller настоящий Helm, поэтому `helm list -A` показывает и релизы Flux. Но что в них должно быть, решает `HelmRelease` в git, а не ручной `helm upgrade`.

Важные поля `HelmRelease`:

- `interval` как часто сверять релиз;
- `chart.spec.version`: версию чарта закрепляют, иначе Flux сам обновит релиз на новую;
- `install.remediation.retries` и `upgrade.remediation.retries`: сколько раз повторять при неудаче;
- `driftDetection: {mode: enabled}`: откатывать ручные правки ресурсов релиза (поля, которые меняет другой контроллер, исключают через `driftDetection.ignore`, пример в [уроке 9.6](06-progressive-delivery.md));
- `values`: то же, что `--set` или `-f values.yaml` в Helm.

> **Главное:** `HelmRelease` это описание релиза, за которым следит контроллер, и версию чарта в нём закрепляют.
{: .key}

### Как читать статус объектов Flux: Ready, ревизия, события

Итог последней сверки каждый объект (`GitRepository`, `Kustomization`, `HelmRelease`) пишет в свой `status`, и смотреть надо туда. Главное там:

- **Ready**: `True`, если сверка прошла и всё применено, `False` при ошибке, `Unknown`, пока сверка идёт;
- **Revision**: какой коммит применён, например `main@sha1:a1b2c3d4`; по нему видно, доехало ли твоё изменение;
- **Message**: причина человеческими словами.

Всё это печатает `flux get`, например `flux get kustomizations`:

```text
NAME            REVISION              SUSPENDED  READY  MESSAGE
infrastructure  main@sha1:a1b2c3d4     False      True   Applied revision: main@sha1:a1b2c3d4
apps            main@sha1:a1b2c3d4     False      False  dependency 'flux-system/infrastructure-config' is not ready
```

Ревизия у обоих слоёв одна, значит, git скачан. `apps` не сломан сам, а ждёт другой слой, поэтому я иду по цепочке `dependsOn` к первому `False` с настоящей ошибкой: чинить надо там. Подробности покажет `flux logs`.

`Ready=False` значит «последняя сверка не удалась», а не «кластер лежит». И `Ready=True` не значит, что приложение здорово: Flux лишь применил то, что в git, а здоровье проверяют пробами и метриками.

> **Главное:** статус читают по колонкам READY, REVISION и MESSAGE и идут по цепочке к первому настоящему `False`.
{: .key}

### Интервал, ручной запуск и как ускорить сверку

У каждого объекта есть `interval`: как часто контроллер перечитывает источник и сверяет. Задержки складываются по цепочке:

```mermaid
flowchart TD
    M["merge в main"] -->|"до interval GitRepository, например 1 минута"| N["Новая ревизия источника"]
    N -->|"kustomize-controller реагирует сразу"| AP["Файлы применены,<br>изменился HelmRelease"]
    AP -->|"helm-controller реагирует сразу,<br>затем helm upgrade"| P["Поды пересоздаются:<br>от секунд до минут"]
```

В худшем случае ждать придётся около одного `interval` у `GitRepository` плюс время выкатки. Ускорить можно вручную: `flux reconcile source git flux-system` (перечитать git сейчас) или `flux reconcile kustomization apps --with-source` (и сразу применить слой `apps`). Это не обход GitOps: кластер ты не меняешь.

> **Прикинь сам:** `GitRepository` с `interval: 1m`, `Kustomization` с `interval: 10m`. Через сколько примерно доедет merge?
{: .predict}

Примерно за минуту: новую ревизию `Kustomization` применяет сразу, по событию. Свои десять минут ей нужны, чтобы вернуть дрейф, когда никто не коммитит.

Ставить интервалы в секунды незачем: каждая сверка это запросы к GitHub, у которого есть лимиты, и нагрузка на API кластера. GitHub может и сам сообщать о коммите (webhook через объект `Receiver`), но у kind на ноутбуке нет адреса, по которому ему постучаться.

> **Главное:** задержка складывается из `interval` источника и времени выкатки, а ускорить её можно командой `flux reconcile`.
{: .key}

### Приостановка: suspend и resume

Во время инцидента бывает нужно поправить объект руками так, чтобы Flux не затёр правку. `flux suspend kustomization apps` ставит слой на паузу. Но ресурсы релиза откатывает ещё и helm-controller, поэтому релиз ставят на паузу отдельно: `flux suspend helmrelease notes -n notes`. `flux resume` снимает паузу, Flux сразу сверяет кластер с git и **затирает всё, что ты сделал руками и не отразил в git**.

Скажем, ночью ты поднял реплики до 10 командой `kubectl scale`. Утром впиши 10 в git через PR (или реши вернуть 4) и только потом делай `resume`, иначе вернётся 4 и сервис снова просядет. А если коммит не доезжает, первым делом посмотри колонку `SUSPENDED` в `flux get`: забытая пауза частая причина.

> **Главное:** пауза временная, а перед `resume` изменения вносят в git, иначе они пропадут.
{: .key}

### Ветка, pull request и защита main: как GitOps ложится на процесс

Что попало в `main`, то и применится, поэтому вся безопасность выкатки переезжает в то, как изменения попадают в `main`. Обычный путь идёт через ветку ([урок 3.1](../03-git-ci/01-git-basics.md)) и pull request:

```mermaid
flowchart LR
    B["Ветка fix-replicas<br>твои правки"] --> PR["Pull request<br>описание изменения"] --> CI["CI-проверки<br>YAML валиден, чарт собирается"] --> RV["Ревью коллеги<br>смотрит diff"] --> MG["Merge в main"] --> FL["Flux применяет:<br>через минуту в кластере"]
```

- **Защита ветки** (branch protection): настройка GitHub, при которой в `main` нельзя запушить напрямую, только через PR ([урок 3.2](../03-git-ci/02-remotes-workflow.md)) с одобрением и зелёными проверками. Для репозитория прода это обязательно.
- **CI для манифестов** проверяет то, что Flux потом применит: валидность YAML, сборку Kustomize, схему ресурсов (утилита kubeconform). Опечатка `replicaCount: "four"` тогда краснеет в PR, а не в кластере.

Права на merge в `main` это права на деплой в прод, выдавай их так же осторожно. GitOps делает выкатку повторяемой и прозрачной, а безопасной её делают ревью, CI и постепенная выкатка ([урок 9.6](06-progressive-delivery.md)).

> **Главное:** Flux доверяет git, поэтому безопасность выкатки это ревью, CI и защита `main`.
{: .key}

### Что делает Flux, когда Helm-обновление падает: remediation

`helm upgrade` может не удаться: чарт не собирается, тег образа неверный, поды не стартуют. Что делать дальше, задаёт блок `remediation`:

1. Контроллер повторяет обновление столько раз, сколько указано в `retries`.
2. Если попытки кончились, ставит `Ready=False` с причиной `retries exhausted` и **останавливается**, чтобы не крутить заведомо неудачную выкатку.
3. Счётчики сбрасываются сами, когда в git меняется `spec`, values или версия чарта. Если причина вне git (пропал Secret, недоступен реестр), выполни `flux reconcile helmrelease notes -n notes --reset`.

Отдельно действует `upgrade.remediation.strategy`, по умолчанию `rollback`: при `retries` больше нуля Flux после неудачи откатывает релиз на прошлую рабочую ревизию, как `helm rollback`. Откат происходит только в кластере, в git остаётся плохой коммит, поэтому `HelmRelease` остаётся `Ready=False`.

Например, `retries: 3`, а в values указан тег `0.99.0`, которого нет. Новые поды уходят в `ImagePullBackOff` (образ не скачивается), и после четырёх попыток релиз останавливается, а старые поды продолжают отвечать. Ты делаешь revert тега, и релиз зеленеет сам.

> **Главное:** после исчерпания попыток Flux останавливается до исправления причины: правка спеки в git запускает новую попытку сама, `--reset` нужен, когда причина вне спеки.
{: .key}

### Как Flux знает, что удалять: инвентарь

В кластере тысячи объектов, и Flux не должен снести чужое. Поэтому он помнит свои, как гардеробщик помнит выданные номерки.

При каждом применении `Kustomization` записывает **инвентарь** (inventory): список всех объектов, которые он создал, в своём разделе `status`. На самих объектах ставятся метки `kustomize.toolkit.fluxcd.io/name` и `.../namespace`: «меня создал такой-то слой». При следующей сверке Flux сравнивает новый список из git со старым инвентарём. Тех, кто был в инвентаре и пропал из git, он удаляет (это и есть prune). Всё, чего в инвентаре не было, он не трогает.

```text
 сверка 1: файлы в git [A, B, C]  -> инвентарь [A, B, C]
 сверка 2: файлы в git [A, C]     -> B был в инвентаре, в git нет: удалить B
                                     руками созданный ресурс D: в инвентаре нет, не трогать
```

Созданный руками `kubectl create configmap tmp` Flux не тронет: его нет в инвентаре, и убирать такой мусор придётся самому. А `ConfigMap`, который ты убрал из git, будет удалён.

> **Прикинь сам:** ты переименовал слой `apps` в `apps-v2` при `prune: true`. Что будет со старыми ресурсами?
{: .predict}

У нового слоя инвентарь пустой, поэтому старые ресурсы могут остаться без владельца и сами не подрезаться: переименовывай слои осторожно.

> **Главное:** prune удаляет только то, что слой сам создал: оно записано в инвентаре.
{: .key}

### Как Flux попадает в кластер: bootstrap

Кто установит Flux, который устанавливает всё остальное? Один раз это делают руками, командой `flux bootstrap github`, а дальше Flux управляет и **самим собой**. Команда:

1. создаёт репозиторий на GitHub, если его нет;
2. кладёт в `clusters/kind/flux-system/` манифесты самого Flux (`gotk-components.yaml` и `gotk-sync.yaml`; gotk это GitOps Toolkit);
3. ставит контроллеры в namespace `flux-system`;
4. создаёт `GitRepository` и `Kustomization`, которые следят за этим каталогом;
5. добавляет в репозиторий **deploy key** (ключ к одному репозиторию, по умолчанию только чтение), а закрытую часть кладёт в Secret кластера.

Значит, сам Flux обновляют так же, как приложение: правкой файла в git. Токен GitHub нужен только для bootstrap, потом его можно отозвать: читает репозиторий Flux по deploy key. Если ключ перестал работать, удали Secret `flux-system` и повтори bootstrap с действующим токеном.

> **Главное:** bootstrap запускают один раз, а дальше Flux управляет и собой, и всем остальным из git.
{: .key}

### Структура репозитория и секреты

Репозиторий `notes-gitops` отделён от кода `notes`: у желаемого состояния свои права, ритм изменений и история. Раскладка:

```text
clusters/kind/        точка входа кластера: flux-system и три Kustomization
infrastructure/
  controllers/        HelmRelease контроллеров
  configs/            Gateway, ClusterSecretStore
apps/notes/           HelmRelease приложения
```

Важная граница: **git хранит конфигурацию, но не состояние**. Конфигурация это «какие ресурсы должны быть», а состояние это накопленное работой: записи в базе, содержимое Vault, пароли. Поэтому:

- секретов в репозитории нет: пароль базы приходит из Vault через ESO, а в git лежит только `ExternalSecret` со ссылкой на путь ([урок 9.2](02-vault-k8s-eso.md));
- на новом кластере Vault пуст и запечатан, его инициализируют заново (`scripts/seed-vault.sh`);
- данные баз из git не восстановить, для них нужны бэкапы.

Хранить секреты в самом git тоже можно: SOPS шифрует файлы, а Flux умеет их расшифровывать. В курсе не используем.

> **Главное:** git хранит конфигурацию, но не состояние: секреты приходят из Vault, а данные баз восстанавливают из бэкапов.
{: .key}

### Откат: revert против правки поверх

- **`git revert <коммит>`** создаёт новый коммит, отменяющий плохой. В истории видно и ошибку, и откат. Так откатывают в GitOps.
- **Правка поверх** годится, если причина известна и мелкая.
- **`git push --force`** переписывает историю: на общей ветке она расходится у коллег и у Flux, и часть изменений может пропасть.

И помни: релиз `Ready=False` не значит «сервис лежит». При rolling update ([урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)) старые поды гасятся, только когда готовы новые.

> **Главное:** откатывают через `git revert`, а `push --force` на общей ветке не используют.
{: .key}

### Argo CD: сравнение

Argo CD v3.5.3 решает ту же задачу центральным сервером с веб-интерфейсом, объектом `Application` и `ApplicationSet` для многих кластеров. Flux это набор контроллеров без своего UI. Argo CD выбирают ради панели и многих команд, Flux ради лёгкой схемы. Необязательная установка есть в конце практики.

> **Главное:** Argo CD это сервер с интерфейсом, Flux набор контроллеров, а задачу оба решают одинаково.
{: .key}

### Где это встретится дальше

- В [уроке 9.4](04-cert-manager-tls.md) сертификат кластера `notes-tls` перестанет создаваться командой и станет ресурсом в git.
- В [уроке 9.5](05-cnpg.md) база данных станет ресурсом в git.
- В [уроке 9.6](06-progressive-delivery.md) выкатка новых версий будет идти постепенно, тоже из git.

## Практика

Файлы Flux собери по образцам, проверяя путь и назначение каждого репозитория. В итоговой цепочке нужно найти источник, порядок зависимостей и параметры приложения; команды установки контроллеров можно выполнять по инструкции. Самостоятельно измени желаемое состояние через Git и объясни, как Flux применил изменение и исправил ручной дрейф.

Все задания идут на **новом** кластере. Старый кластер из тем 5 и 9.1-9.2 создавался ручными командами, а мы хотим доказать, что весь стенд воспроизводится из git.

### Если у тебя 8 ГБ

Вместо `replicaCount: 3` ставь `1`. Кластер `notes` делай с одним worker: сделай копию `~/notes/kind/kind.yaml` под именем `kind-small.yaml`, убери в ней второй `role: worker` и подставляй эту копию везде, где в командах стоит `kind/kind.yaml`. Vault оставь: без него приложение не получит пароль базы. Остальное работает так же.

### Задание 1. Новый кластер и bootstrap Flux

**Цель:** поднять чистый кластер и подключить его к репозиторию `notes-gitops` командой `flux bootstrap`.

**Предскажи:** сколько подов появится в namespace `flux-system` и что Flux сам закоммитит в репозиторий?

<details markdown="1">
<summary>Ответ</summary>

Четыре пода по одному на контроллер: source, kustomize, helm, notification (image-контроллеры не входят в набор по умолчанию). В репозиторий Flux закоммитит свои манифесты в `clusters/kind/flux-system/`: `gotk-components.yaml` и `gotk-sync.yaml`.

</details>

**Разбор команд.**

- `kind delete cluster --name notes` удаляет старый кластер, `kind create cluster --config ~/notes/kind/kind.yaml` создаёт новый по конфигурации проекта ([урок 5.1](../05-kubernetes/01-why-k8s-cluster.md)).
- `cd "$(mktemp -d)"`: `mktemp -d` создаёт пустой временный каталог и печатает его путь, `$(...)` подставляет путь в `cd`.
- `V=2.9.5` переменная с версией, `${V}` подставляет её в адрес. `curl -fsSLO <url>`: `-f` завершиться ошибкой при коде 4xx/5xx, `-s` без прогресса, `-S` но показать ошибку, `-L` идти по перенаправлениям, `-O` сохранить файл под его именем.
- `grep ... | sha256sum -c` (на macOS `shasum -a 256 -c`): `grep` оставляет из файла сумм одну строку про наш архив, `-c` проверяет по ней скачанный файл. Так убеждаешься, что архив скачан целым и не подменён. Строка `OK` означает, что сумма совпала.
- `sudo install -m 0755 flux /usr/local/bin/flux` копирует программу в каталог из `PATH` с правами «запуск всем».
- `read -rs GITHUB_TOKEN` читает строку в переменную без эха на экран (`-s`) и без обработки обратных слэшей (`-r`). `export` передаёт её программам. Так токен не попадает в историю shell.
- `flux check --pre` проверяет, что кластер и CLI подходят для установки Flux.
- `flux bootstrap github --owner ... --repository=notes-gitops --branch=main --path=clusters/kind --personal --private=false`: `--owner` владелец на GitHub, `--path` каталог в репозитории для этого кластера, `--personal` репозиторий принадлежит пользователю (не организации), `--private=false` создать публичный.

**Шаги:**

1. Удали старый кластер и создай новый из конфигурации проекта. Это сотрёт всё, что жило в старом: Vault с секретами, данные Postgres, бэкапы на PVC `pg-backups` и стек мониторинга из 8.9 (его вернёшь в [уроке 9.6](06-progressive-delivery.md)). Закончи прошлые задания, а если заметки нужны, сначала сними дамп на свою машину: `kubectl -n notes exec postgres-0 -- pg_dump -U notes notes > ~/notes-before-flux.sql`. Потом:

```bash
kind delete cluster --name notes
kind create cluster --config ~/notes/kind/kind.yaml
kubectl config use-context kind-notes
kubectl get nodes
```

2. Установи flux CLI v2.9.5 со сверкой SHA256 (без `curl | bash`, чтобы проверить, что скачал то, что нужно):

```bash
cd "$(mktemp -d)"   # временный каталог
V=2.9.5
curl -fsSLO "https://github.com/fluxcd/flux2/releases/download/v${V}/flux_${V}_linux_amd64.tar.gz"
curl -fsSLO "https://github.com/fluxcd/flux2/releases/download/v${V}/flux_${V}_checksums.txt"
grep "flux_${V}_linux_amd64.tar.gz" "flux_${V}_checksums.txt" | sha256sum -c   # на macOS: ... | shasum -a 256 -c
tar -xzf "flux_${V}_linux_amd64.tar.gz"
sudo install -m 0755 flux /usr/local/bin/flux
flux --version
```

На ARM (Apple Silicon, ВМ на ARM) замени `amd64` на `arm64`. На macOS проще `brew install flux`, тогда шаг со сверкой пропусти.

3. Создай на GitHub пустой публичный репозиторий `notes-gitops` (без README). Создай fine-grained токен только на этот репозиторий с правами Contents: Read and write и Administration: Read and write (второе нужно, чтобы bootstrap добавил deploy key). Токен не пиши в файлы и историю:

```bash
export GITHUB_USER="<твой-логин>"
read -rs GITHUB_TOKEN && export GITHUB_TOKEN   # вставь токен и Enter, он не отобразится
flux check --pre
```

4. Запусти bootstrap:

```bash
flux bootstrap github \
  --owner="$GITHUB_USER" \
  --repository=notes-gitops \
  --branch=main \
  --path=clusters/kind \
  --personal --private=false
```

5. Клонируй репозиторий и посмотри, что сделал Flux:

```bash
git clone "https://github.com/${GITHUB_USER}/notes-gitops.git" ~/notes-gitops
ls ~/notes-gitops/clusters/kind/flux-system
kubectl get pods -n flux-system
flux get sources git
```

6. Чтобы `git push` в следующих заданиях не просил пароль, вшей токен в адрес `origin` (токен ляжет открытым текстом в `~/notes-gitops/.git/config`, на учебной машине это допустимо, в работе используй SSH-ключ или менеджер учётных данных):

```bash
git -C ~/notes-gitops remote set-url origin "https://${GITHUB_USER}:${GITHUB_TOKEN}@github.com/${GITHUB_USER}/notes-gitops.git"
```

**Что должно получиться:**

```text
NAME             REVISION              SUSPENDED  READY  MESSAGE
flux-system      main@sha1:3f9c1a2b     False      True   stored artifact for revision 'main@sha1:3f9c1a2b'
```

`kubectl get pods -n flux-system` покажет четыре контроллера:

```text
NAME                                       READY   STATUS    RESTARTS   AGE
helm-controller-5f7c9d8b6-xk2lp            1/1     Running   0          2m
kustomize-controller-6d4b7c9f5-q8v7r       1/1     Running   0          2m
notification-controller-7c8d6b5f9-m4n2s    1/1     Running   0          2m
source-controller-5b9d7c6f8-t6w9z          1/1     Running   0          2m
```

Хеши в именах у тебя другие. Каталог содержит `gotk-components.yaml`, `gotk-sync.yaml`, `kustomization.yaml`.

**Как читать вывод:** колонка `REVISION` показывает ветку и сокращённый хеш последнего коммита, который Flux скачал (у тебя он другой). `READY True` и сообщение `stored artifact` значит, что source-controller успешно забрал репозиторий. `SUSPENDED False` значит, что источник не приостановлен.

**Объясни себе:**

- Почему Flux управляет сам собой (файлы `gotk-*` лежат в git)?

**Типичные ошибки:**

- `flux bootstrap github` падает с `failed to create repository: ... 404 Not Found`, а при готовом репозитории `could not add deploy key: 403`: у токена нет права Administration, добавь и повтори.
- `error: no context exists with the name: "kind-notes"`: кластер не создан или не тот контекст, выполни `kubectl config get-contexts`.
- `git@github.com: Permission denied (publickey)` при клоне по SSH: на этой машине нет SSH-ключа для GitHub. В задании клон идёт по HTTPS (публичный репозиторий читается без входа); для записи по SSH сначала настрой ключ, как в [уроке 3.2](../03-git-ci/02-remotes-workflow.md), либо пушь по HTTPS с токеном.
- `remote: Invalid username or password` или `Authentication failed` при `git push`: HTTPS-клон без токена. Выполни шаг 6 этого задания.
- `sha256sum: WARNING: 1 computed checksum did NOT match`: архив повреждён, скачай заново.

> Не уверен, что понял вывод `flux get all -A`? Вставь его в нейросеть и спроси, у какого слоя настоящая ошибка, а какой просто ждёт зависимость. Проверь ответ по правилу чтения статуса из теории.
{: .ai}

### Задание 2. Инфраструктура слоями с dependsOn

**Цель:** описать контроллеры и конфигурации платформы в git и увидеть, что порядок задан `dependsOn`.

**Предскажи:** что покажет `flux get kustomizations` сразу после пуша, если `infrastructure-config` зависит от `infrastructure`, а тот ещё ставит Envoy Gateway?

<details markdown="1">
<summary>Ответ</summary>

`infrastructure` будет `Unknown` или `Reconciling` (идёт установка чарта), а `infrastructure-config` останется с сообщением `dependency 'flux-system/infrastructure' is not ready`. Он не применяется, пока зависимость не станет `Ready`.

</details>

**Разбор новых частей.**

- Формат `metadata: {name: envoy-gateway, namespace: flux-system}` в YAML это короткая запись словаря в одну строку (то же, что три строки с отступами).
- Три `HelmRepository` описывают, откуда брать чарты. Envoy Gateway лежит в OCI-реестре (`type: oci`, `oci://docker.io/envoyproxy`), ESO и Vault в обычных Helm-репозиториях.
- `install: {createNamespace: true, crds: CreateReplace}` создать namespace при установке и обновлять CRD чарта при установке и апгрейде (Helm по умолчанию CRD не обновляет).
- Функция `mk` в оболочке: несколько `echo` по строке собирают YAML-файл для Flux `Kustomization`. Аргументы: имя слоя (`$1`), путь (`$2`), зависимость (`$3`). Строка с `dependsOn` печатается, только если третий аргумент не пустой (`[ -n "$3" ]`). Такая функция нужна, чтобы не набирать три почти одинаковых файла вручную.
- `flux reconcile source git flux-system` просит Flux не ждать таймера и прямо сейчас перечитать git. `flux get kustomizations --watch` печатает статусы и обновляет их (выход `Ctrl+C`).

**Шаги:**

1. Создай структуру:

```bash
cd ~/notes-gitops
mkdir -p infrastructure/controllers infrastructure/configs apps/notes
```

2. Источники чартов и релизы одним файлом `infrastructure/controllers/releases.yaml`: Envoy Gateway v1.9.2, ESO v2.11.0 и Vault (standalone, файловое хранилище, как в [уроке 9.1](01-secrets-problem-vault.md)). Чарт Vault 0.34.1 проверен по индексу чартов HashiCorp, а образ Vault закреплён тегом 2.1.1: версия чарта и версия Vault это разные вещи, без `image.tag` ты получил бы ту, что зашита в чарт. Как в уроке 9.1, `injector` (вспомогательный под для подстановки секретов) выключен. Источники лежат в `flux-system`, релизы ставят чарты в свои namespace:

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata: {name: envoy-gateway, namespace: flux-system}
spec: {type: oci, interval: 1h, url: "oci://docker.io/envoyproxy"}   # чарт в OCI-реестре
---
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata: {name: external-secrets, namespace: flux-system}
spec: {interval: 1h, url: "https://charts.external-secrets.io"}
---
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata: {name: hashicorp, namespace: flux-system}
spec: {interval: 1h, url: "https://helm.releases.hashicorp.com"}
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: {name: envoy-gateway, namespace: flux-system}
spec:
  interval: 10m
  targetNamespace: envoy-gateway-system
  releaseName: envoy-gateway      # без этого Flux назвал бы релиз envoy-gateway-system-envoy-gateway
  install: {createNamespace: true, crds: CreateReplace}
  upgrade: {crds: CreateReplace}
  chart:
    spec: {chart: gateway-helm, version: "1.9.2", sourceRef: {kind: HelmRepository, name: envoy-gateway}}
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: {name: external-secrets, namespace: flux-system}
spec:
  interval: 10m
  targetNamespace: external-secrets
  releaseName: external-secrets
  install: {createNamespace: true}
  chart:
    spec: {chart: external-secrets, version: "2.11.0", sourceRef: {kind: HelmRepository, name: external-secrets}}
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: {name: vault, namespace: flux-system}
spec:
  interval: 10m
  targetNamespace: vault
  releaseName: vault              # от имени релиза зависят имена vault-0 и сервиса vault
  install: {createNamespace: true, disableWait: true}   # запечатанный Vault не Ready, не ждём его под
  upgrade: {disableWait: true}
  chart:
    spec: {chart: vault, version: "0.34.1", sourceRef: {kind: HelmRepository, name: hashicorp}}
  values:
    server: {image: {tag: "2.1.1"}, standalone: {enabled: true}, dataStorage: {size: 1Gi}}
    injector: {enabled: false}
```

3. Список ресурсов слоя (`kustomization.yaml` из [урока 5.10](../05-kubernetes/10-kustomize.md)):

```bash
cat > infrastructure/controllers/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - releases.yaml
YAML
```

4. Конфиги платформы. Namespace и Gateway берём из своего проекта как есть, `ClusterSecretStore` тоже:

```bash
# между файлами нужен разделитель ---, иначе объекты склеятся в один документ
{ cat ~/notes/k8s/base/00-namespace.yaml; echo '---'
  cat ~/notes/k8s/base/30-envoyproxy.yaml; echo '---'
  cat ~/notes/k8s/base/31-gateway.yaml; } > infrastructure/configs/gateway.yaml
cp ~/notes/k8s/platform/clustersecretstore.yaml infrastructure/configs/clustersecretstore.yaml
cat > infrastructure/configs/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - gateway.yaml
  - clustersecretstore.yaml
YAML
```

Namespace `notes` теперь создаёт Flux, а не ты. Секрет `notes-tls` в git не лежит, поэтому позже `Gateway` будет жаловаться на его отсутствие: до урока 9.4 это нормально.

5. Три Flux-`Kustomization` в `clusters/kind/` (у первого нет зависимостей, у остальных `dependsOn` на предыдущий). `wait: true` получает только `infrastructure`. `ClusterSecretStore` из второго слоя станет `Ready` лишь после инициализации Vault и появления ServiceAccount `notes`, а его создаёт чарт из третьего слоя. С `wait` слой `apps` ждал бы его вечно:

```bash
mk() {  # имя, путь, зависимость
  { echo "apiVersion: kustomize.toolkit.fluxcd.io/v1"
    echo "kind: Kustomization"
    echo "metadata: {name: $1, namespace: flux-system}"
    echo "spec:"
    echo "  interval: 10m"
    echo "  path: $2"
    echo "  prune: true"
    [ "$1" = infrastructure ] && echo "  wait: true          # Ready только когда ресурсы реально готовы"
    echo "  timeout: 10m"
    [ -n "$3" ] && printf '  dependsOn:\n    - name: %s\n' "$3"
    echo "  sourceRef: {kind: GitRepository, name: flux-system}"
  } > "clusters/kind/$1.yaml"; }
mk infrastructure ./infrastructure/controllers ""
mk infrastructure-config ./infrastructure/configs infrastructure
mk apps ./apps/notes infrastructure-config
cat clusters/kind/apps.yaml
```

6. Положи заглушку и запушь. `apps/notes/kustomization.yaml` пока с пустым списком ресурсов:

```bash
printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: []\n' > apps/notes/kustomization.yaml
git add -A && git commit -m "Инфраструктура платформы и слои dependsOn" && git push
flux reconcile source git flux-system
flux get kustomizations --watch
```

**Что должно получиться:** через несколько минут (на первом запуске скачиваются образы):

```text
NAME                   REVISION           SUSPENDED  READY  MESSAGE
flux-system            main@sha1:8d2e0c4a  False      True   Applied revision: main@sha1:8d2e0c4a
infrastructure         main@sha1:8d2e0c4a  False      True   Applied revision: main@sha1:8d2e0c4a
...                    (и так для infrastructure-config и apps: все READY True)
```

Затем `kubectl get gateway -n notes` показывает `notes-gw`, а под Vault `0/1`: он запечатан, это нормально.

```text
NAME       CLASS   ADDRESS   PROGRAMMED   AGE
notes-gw   eg                False        2m
```

`PROGRAMMED False` или пустой `ADDRESS` на этом этапе ожидаемы: нет секрета `notes-tls`, он появится в 9.4. В `kubectl describe gateway notes-gw -n notes` увидишь про отсутствующий `notes-tls`, и ошибки в этом нет.

**Как читать вывод:** каждая строка это один Flux `Kustomization`. Все должны прийти к `READY True` и одинаковой `REVISION`: они применили один и тот же коммит. Пока идёт установка, в `MESSAGE` у зависимых слоёв будет `dependency ... is not ready`: это и есть работа `dependsOn`, ошибки в этом нет.

**Объясни себе:**

- Что дал `wait: true` в `infrastructure` и почему `dependsOn` без него слабее?

**Типичные ошибки:**

- `kustomization path not found: stat /tmp/kustomization-.../infrastructure/controllers: no such file or directory`: путь в `spec.path` не совпадает с каталогом в репозитории или файлы не запушены: сверь путь и `git push`.
- `dependency 'flux-system/infrastructure' is not ready` долго висит: сама зависимость упала, смотри `flux get kustomization infrastructure` и `flux get helmreleases -A`, а не dependent.
- `no matches for kind "Gateway" in version "gateway.networking.k8s.io/v1"`: CRD Gateway API ещё не установлены, то есть `infrastructure` не готов или `dependsOn` не задан.

> Попроси нейросеть написать `HelmRelease` по описанию и сверь версию API и поле `chart.spec.version` с тем, что стоит в практике: нейросети нередко используют устаревший `v2beta1` и забывают закрепить версию.
{: .ai}

### Задание 3. Приложение через HelmRelease, изменение и дрейф

**Цель:** отдать «Заметки» под управление Flux, поменять реплики через git и убедиться, что ручные правки откатываются.

**Предскажи:** ты выполнишь `kubectl scale deployment notes -n notes --replicas=10`. Сколько реплик будет через пару минут и почему? А если изменить `replicaCount` в git?

<details markdown="1">
<summary>Ответ</summary>

Если включён `driftDetection`, вернётся к значению из values (три): helm-controller заметит расхождение и исправит. Через git реплики станут теми, что записаны в коммите, и в `git log` останется след, кто и когда это решил.

</details>

**Разбор команд.**

- `helm package helm/notes --destination /tmp` упаковывает каталог чарта в архив `notes-0.4.0.tgz` (версия берётся из `Chart.yaml`).
- `echo "$GHCR_TOKEN" | helm registry login ghcr.io -u "$GITHUB_USER" --password-stdin` входит в реестр, читая пароль из стандартного ввода (так токен не попадает в аргументы команды и историю).
- `helm push <архив> oci://ghcr.io/<логин>/charts` отправляет чарт в реестр как OCI-артефакт.
- `flux reconcile kustomization apps --with-source` просит перечитать сначала git, потом применить слой `apps` немедленно.
- `sed -i 's/replicaCount: 3/replicaCount: 4/' файл` заменяет в файле текст (`s/что/на что/`), флаг `-i` правит на месте.
- `git commit -am "..."` делает коммит всех изменённых отслеживаемых файлов, `git revert --no-edit HEAD` создаёт коммит, отменяющий последний, без открытия редактора.

**Шаги:**

1. Сначала поправь сетевую политику чарта. Правило `allow-dns` из 5.12 лежит в `k8s/base/`, в новый кластер оно не попадёт, а политика чарта без него не пустит приложение к DNS: имя `db` не разрешится и `/readyz` ответит 503. Доступ для Prometheus из урока 8.9 сохрани, он понадобится в 9.6. В `helm/notes/templates/networkpolicy.yaml` замени блоки `ingress` и `egress` (всё от строки `  ingress:` до {% raw %}`{{- end }}`{% endraw %}):

```yaml
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: envoy-gateway-system
        - namespaceSelector:          # Prometheus забирает /metrics
            matchLabels:
              kubernetes.io/metadata.name: monitoring
      ports:
        - {protocol: TCP, port: 8080}
  egress:
    - to:                             # DNS кластера
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: postgres
      ports:
        - {protocol: TCP, port: 5432}
```

Теперь упакуй чарт и опубликуй в OCI-реестр ghcr.io (версия чарта 0.4.0, appVersion 0.7.0):

```bash
cd ~/notes
git add helm/notes && git commit -m "chart: DNS и Prometheus в NetworkPolicy"
helm package helm/notes --destination /tmp
read -rs GHCR_TOKEN && export GHCR_TOKEN   # classic PAT с правом write:packages, не тот токен, что для bootstrap
echo "$GHCR_TOKEN" | helm registry login ghcr.io -u "$GITHUB_USER" --password-stdin
helm push /tmp/notes-0.4.0.tgz "oci://ghcr.io/${GITHUB_USER}/charts"
helm registry logout ghcr.io   # вышли: токен больше не нужен
# образ 0.7.0 ты нигде не публиковал: собираем и загружаем в узлы нового кластера
docker build -t "ghcr.io/${GITHUB_USER}/notes:0.7.0" .
kind load docker-image "ghcr.io/${GITHUB_USER}/notes:0.7.0" --name notes
```

Токену для записи пакетов нужно право `write:packages` (fine-grained токены GitHub Packages не поддерживают, создай classic PAT только с этим правом; токен из bootstrap не подойдёт). В GitHub открой пакет `charts/notes` и сделай его публичным (Package settings, Change visibility), иначе Flux не сможет его скачать без секрета. Если пакет должен остаться приватным, создай в `notes` секрет `kubectl -n notes create secret docker-registry ghcr --docker-server=ghcr.io --docker-username="$GITHUB_USER" --docker-password="$GHCR_TOKEN"` (токену тут хватит `read:packages`) и добавь в `HelmRepository` строку `secretRef: {name: ghcr}`.

2. Пропиши приложение. `~/notes-gitops/apps/notes/release.yaml` (подставь свой логин вместо `<github-user>`):

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata: {name: notes, namespace: notes}
spec: {type: oci, interval: 10m, url: "oci://ghcr.io/<github-user>/charts"}
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: {name: notes, namespace: notes}
spec:
  interval: 1m                         # для опыта с дрейфом; в бою обычно 5-10 минут
  timeout: 1m                          # ждать готовности подов не дольше минуты (для опыта; в бою больше)
  chart:
    spec: {chart: notes, version: "0.4.0", sourceRef: {kind: HelmRepository, name: notes}}
  install: {remediation: {retries: 1}}   # для опыта один повтор, чтобы сбой в шаге 7 был виден быстро
  upgrade: {remediation: {retries: 1}}
  driftDetection: {mode: enabled}      # откатывать ручные правки ресурсов релиза
  values:
    replicaCount: 3
    image: {repository: "ghcr.io/<github-user>/notes", tag: "0.7.0"}
    externalSecret: {enabled: true}
```

3. Добавь базу и подключи файлы. Postgres и бэкап не входят в чарт, поэтому на новом кластере их тоже ставит Flux, из манифестов твоего проекта:

```bash
cd ~/notes-gitops
cp ~/notes/k8s/base/40-postgres.yaml ~/notes/k8s/base/60-pg-backup-cronjob.yaml apps/notes/
cat > apps/notes/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - release.yaml
  - 40-postgres.yaml
  - 60-pg-backup-cronjob.yaml
YAML
git add -A && git commit -m "Приложение notes через HelmRelease" && git push
flux reconcile kustomization apps --with-source
flux get helmreleases -n notes
```

Релиз пока не `Ready`: Vault запечатан и Secret `notes-db` взять неоткуда. Это чинит следующий шаг.

4. Vault на новом кластере пуст и запечатан, а это состояние, а не конфигурация: в git его нет. Ключи в `~/.notes-secrets` остались от старого кластера и больше не подходят, а новый `seed-vault.sh` отказывается перезаписывать существующий файл. Убери старый в сторону и инициализируй заново как в 9.1 (скрипт сам дождётся пода Vault). Потом подтолкни ESO и релиз, чтобы не ждать таймеров:

```bash
mv ~/.notes-secrets ~/.notes-secrets.old-$(date +%F)
cd ~/notes && bash scripts/seed-vault.sh
kubectl annotate clustersecretstore vault-backend force-sync=$(date +%s) --overwrite
kubectl -n notes annotate externalsecret notes-db force-sync=$(date +%s) --overwrite
kubectl get externalsecret -n notes
flux reconcile helmrelease notes -n notes --reset
kubectl get pods -n notes
```

Секрет `notes-tls` из [урока 5.4](../05-kubernetes/04-ingress-gateway.md) создаётся командой и в git не хранится (автоматически им займётся cert-manager в [уроке 9.4](04-cert-manager-tls.md)). Создай его командой из своей заметки 5.4, если Gateway жалуется на его отсутствие.

5. Измени реплики через git (GNU `sed`; на macOS `sed -i ''`):

```bash
cd ~/notes-gitops
sed -i 's/replicaCount: 3/replicaCount: 4/' apps/notes/release.yaml
git commit -am "Реплик notes: 4" && git push
flux reconcile kustomization apps --with-source
kubectl get deployment notes -n notes
```

6. Теперь вмешайся руками, как в инциденте:

```bash
kubectl scale deployment notes -n notes --replicas=10
kubectl get deployment notes -n notes
sleep 90
kubectl get deployment notes -n notes
```

7. Сломай тег образа и откати через историю (`git revert`, а не правка поверх):

```bash
sed -i 's/tag: "0.7.0"/tag: "9.9.9"/' apps/notes/release.yaml
git commit -am "Плохой тег образа" && git push
flux reconcile kustomization apps --with-source
flux get helmreleases -n notes --watch   # сначала Unknown (идёт upgrade, ждём поды до таймаута), потом Ready=False; старые поды живы
# жди 2-3 минуты, пока не появится Ready False и Helm upgrade failed, тогда Ctrl+C и revert
git revert --no-edit HEAD && git push
flux reconcile kustomization apps --with-source
```

**Что должно получиться:** после шага 4 релиз `Ready`, после шага 5 в Deployment 4/4, после шага 6 сначала `10/10`, затем снова `4/4`. На шаге 7 релиз `Ready=False` (старые поды продолжают отвечать, rolling update из [урока 5.7](../05-kubernetes/07-probes-resources-rollouts.md)), после `revert` снова `Ready=True`, а в `git log` две записи.

```text
NAME        REVISION  SUSPENDED  READY  MESSAGE
notes       0.4.0     False      True   Helm install succeeded for release notes/notes.v1 with chart notes@0.4.0
```

**Как читать вывод:** `REVISION 0.4.0` это версия чарта; `notes.v1` в сообщении номер ревизии релиза в Helm (после каждого `upgrade` он растёт: `v2`, `v3`). Колонка `READY` показывает, что релиз применился. На шаге 6 сначала `10/10` (ручная правка), потом снова `4/4` (дрейф откатили): задержку до минуты-двух вызывает интервал сверки. На шаге 7 в `MESSAGE` будет причина ошибки (`Helm upgrade failed`, а внутри `context deadline exceeded` или проблема с образом).

**Объясни себе:**

- Чем `HelmRelease` отличается от ручного `helm install`, и где теперь хранится история релиза?
- Почему без `driftDetection` ручной `scale` мог бы остаться до следующего изменения values?
- Чем `git revert` лучше `push --force` на общей ветке?
- Кому в схеме GitOps остаются права на изменение кластера, а кому нет?

**Типичные ошибки:**

- `denied: permission_denied: The token provided does not match expected scopes` при `helm push`: токену не хватает `write:packages` или он fine-grained. Создай classic PAT с этим правом.
- `failed to get chart version for HelmChart 'notes/notes-notes': failed to fetch ... 401 Unauthorized` или `denied`: пакет в ghcr.io приватный, сделай его публичным или добавь `secretRef` с токеном.
- `flux get helmreleases --watch` висит дольше пяти минут без `False`: проверь, что в `release.yaml` стоят `retries: 1` и `timeout: 1m`; с запасом по умолчанию ожидание растягивается до 8-10 минут.
- `ExternalSecret ... SecretSyncedError`: Vault запечатан или не засеян, вернись к шагу 4 (детали в [уроке 9.2](02-vault-k8s-eso.md)).

### Задание 4. Шаг проекта: репозиторий notes-gitops как источник правды

**Цель:** закрепить состояние проекта: деплой равен merge в `main`, ручных релизов Helm нет, эталон лежит в `~/notes/gitops/`.

**Предскажи:** что покажет `helm list -A` на кластере, где всё поставил Flux?

<details markdown="1">
<summary>Ответ</summary>

Релизы будут (`envoy-gateway`, `external-secrets`, `vault`, `notes`): helm-controller использует Helm внутри. Но их создал Flux, и у каждого есть `HelmRelease` в git.

</details>

**Шаги:**

1. Проверь, что кластер полностью собран из git:

```bash
flux get all -A
helm list -A
```

2. Зеркало эталона в основном репозитории (репозиторий `~/notes` остаётся единственным на курс, а `notes-gitops` служит источником для Flux). `rsync -a --exclude .git` копирует каталог, сохраняя права и время, и не берёт служебный `.git`:

```bash
mkdir -p ~/notes/gitops
rsync -a --exclude .git ~/notes-gitops/ ~/notes/gitops/
cd ~/notes && git add gitops && git commit -m "gitops: зеркало репозитория notes-gitops (урок 9.3)"
```

**Что должно получиться:** `flux get all` без `False` в колонке READY, `helm list` показывает четыре релиза, а у каждого есть `HelmRelease` в git.

```text
NAME   NAMESPACE  REVISION  STATUS    CHART        APP VERSION
notes  notes      1         deployed  notes-0.4.0  0.7.0
```

**Как читать вывод:** пример показывает только строку `notes`, у тебя будут ещё три релиза. `STATUS deployed` значит, что Helm считает релиз установленным, `REVISION` это счётчик версий релиза: после изменений из шагов 5-7 у тебя он больше единицы.

Состояние проекта: репозиторий `notes-gitops` с каталогами `clusters/kind`, `infrastructure`, `apps/notes`, Flux v2.9.5, цепочка `dependsOn` от controllers к configs и apps. Долг: сертификат `notes-tls` создан командой (закроет 9.4), Postgres пока StatefulSet (закроет 9.5).

**Объясни себе:**

- Почему деплой нового релиза теперь выглядит как PR в `notes-gitops`, а не `helm upgrade`?

**Типичные ошибки:**

- `rsync: command not found`: установи (`sudo apt install rsync`) или скопируй каталог через `cp -r`, исключив `.git` вручную.
- `flux get all -A` показывает `False` у `HelmRelease vault` и слой `infrastructure` не становится Ready: релиз ждёт готовности пода, а запечатанный Vault не готов (`kubectl -n vault get pods` покажет `0/1` до `seed-vault.sh`). Проверь, что в `HelmRelease vault` есть `install: {disableWait: true}` и `upgrade: {disableWait: true}`.

### Дополнительно: Argo CD (необязательно, вне цепочки проекта)

Для сравнения поставь Argo CD v3.5.3 в отдельный namespace, открой UI через `kubectl -n argocd port-forward svc/argocd-server 8081:443` и создай `Application` на каталог `apps/notes`. Установка: `kubectl create namespace argocd`, затем `kubectl apply -n argocd --server-side -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.5.3/manifests/install.yaml`. Пароль `admin` читай из секрета `argocd-initial-admin-secret` и нигде не сохраняй. Убери эксперимент: `kubectl delete namespace argocd`.

## Сломай и почини

Скачай скрипт и запусти сценарий. Понадобится кластер из заданий 1-3. Код скрипта пока не читай: здесь тренируется диагностика, а разгадка внутри. В работе наоборот: скрипт из сети сначала читают, вместо `main` в адресе закрепляют хеш коммита и сверяют контрольную сумму.

```bash
curl -fsSL -o /tmp/break-9.3.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/9.3/break.sh
bash /tmp/break-9.3.sh 1      # номер от 1 до 4, или random
```

Починка: `bash /tmp/break-9.3.sh fix` (только после собственной попытки). Сценарии 1 и 3 Flux минут за десять может починить сам: он возвращает в кластер то, что записано в git. Если поломка исчезла раньше, чем ты её нашёл, запусти сценарий ещё раз.

### Симптом

Ты ничего не менял в git, но `flux get all -A` показывает `READY False`, изменение из git не доезжает до кластера, правка, которую ты сделал руками, исчезла, или правка руками не откатывается.

### Гипотезы

Сформулируй по симптому до проверок: не может прочитать репозиторий (доступ или адрес), не находит путь (структура), не ставится чарт (values, образ, реестр), ресурс есть, но правится руками (дрейф). Подумай, какой контроллер отвечает за каждый случай.

### Проверки

```bash
flux get all -A                                   # где именно False
flux logs --level=error --since=10m               # ошибки всех контроллеров
kubectl describe gitrepository flux-system -n flux-system
kubectl describe helmrelease notes -n notes
```

### Исправление

<details markdown="1">
<summary>Разбор четырёх сценариев</summary>

**1. GitRepository не читается.** `flux get sources git` показывает `False` и текст вроде `authentication required` или `repository not found`. Причина: отозван или удалён deploy key в настройках репозитория, репозиторий стал приватным без секрета, либо в `spec.url` неверный адрес (в учебном сценарии адрес испорчен). Исправление: восстановить адрес или доступ (`flux create secret git ...`, либо пересоздать deploy key: `kubectl -n flux-system delete secret flux-system`, затем повторить `flux bootstrap github ...` с действующим токеном; без удаления Secret bootstrap напишет «source secret up to date» и ключ не пересоздаст), затем `flux reconcile source git flux-system`.

**2. HelmRelease: upgrade retries exhausted.** `Helm upgrade failed ... retries exhausted`, `Ready=False`. Причина в этом сценарии: неверный тег образа в `HelmRelease` в кластере, новые поды не становятся готовыми (`ImagePullBackOff`), а старые продолжают работать. Проверка: `flux logs --kind=HelmRelease --name=notes -n notes`, `kubectl describe pod`. Исправление: слой `apps` приостановлен (`SUSPENDED True`) и релиз сломан в кластере, git цел. Выполни `flux resume kustomization apps` и `flux reconcile kustomization apps --with-source`: Flux вернёт тег и retries из git, счётчики сбросятся сами. Если релиз остался в `retries exhausted`, добавь `flux reconcile helmrelease notes -n notes --reset`.

**3. Kustomization path not found.** `kustomization path not found: stat .../apps/notes-typo: no such file or directory`. Причина: в кластере у Kustomization `apps` испорчен `spec.path`, в git он верный (`git ls-tree` это покажет). Проверка: `git ls-tree -r main --name-only` и `kubectl get kustomization apps -n flux-system -o yaml`. Исправление: `flux reconcile kustomization flux-system --with-source`: `flux-system` вернёт путь из git (сам вернул бы не позже чем через 10 минут), `flux resume` не нужен. Если же путь неверен в самом git (опечатка в `apps.yaml`), правь его в git, но это другой сценарий. Сам `apps` пока остаётся в `Ready=False` с ошибкой про path not found.

**4. Правка руками не откатывается.** Ты поставил реплики руками (7), а Flux их не возвращает. Причина: `HelmRelease notes` на паузе, в `flux get helmreleases -n notes` колонка `SUSPENDED` равна `True`, и helm-controller не сверяет релиз. Проверка: `flux get all -A`, `kubectl get helmrelease notes -n notes -o jsonpath='{.spec.suspend}'`. Исправление: `flux resume helmrelease notes -n notes`: Flux сразу вернёт число реплик из git. Нужно другое число, сначала впиши его в git через PR. Для временной ручной работы паузу ставят сознательно (`flux suspend ...`) и обязательно снимают.

</details>

## ИИ в помощь

Нейросеть хорошо расшифровывает статусы Flux, но путает версии API и поля у разных релизов. Общие правила: [ИИ-помощник](../../load-tester/ai.md). Настоящие значения секретов в запрос не вставляй: заменяй их на `CHANGE_ME`.

**Задача:** разобрать статус Flux.

```text
Вот вывод `flux get all -A`:
<вставь таблицу>.
Объясни по цепочке зависимостей, у какого объекта настоящая ошибка, а какой просто ждёт, и какие три проверки сделать.
```
{: .wrap}

**Проверь ответ:** проверь по правилу «иди к первому `False` без сообщения про зависимость». Типичная ошибка: нейросеть советует чинить слой, который лишь ждёт зависимость, или предлагает `--reset`, не исправив причину.

**Задача:** составить манифест.

```text
Напиши `HelmRelease` для чарта `notes` версии 0.4.0 из HelmRepository `notes-charts`, три реплики, с повторами при неудаче и обнаружением дрейфа. Версия Flux 2.9.5.
```
{: .wrap}

**Проверь ответ:** сверь `apiVersion` и поля с практикой урока и проверь `kubectl apply --dry-run=server -f файл`. Типичная ошибка: устаревшая версия API и незакреплённая версия чарта.

**Задача:** составить план отката.

```text
В `main` попал коммит с неверным тегом образа, `HelmRelease` в `retries exhausted`. Составь план действий SRE от диагностики до восстановления.
```
{: .wrap}

**Проверь ответ:** в плане должен быть `git revert`, merge, а `--reset` только если причина вне спеки. Типичная ошибка: `git push --force` или удаление `HelmRelease` руками.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| GitOps | подход: желаемое состояние в git, агент в кластере само приводит кластер к нему |
| декларативный подход | описываешь итог («должно быть три реплики»), а не шаги |
| push / pull | CI толкает изменения в кластер / агент внутри кластера сам забирает их из git |
| Flux | набор контроллеров, реализующих GitOps |
| source-controller | скачивает git и Helm-репозитории |
| kustomize-controller | применяет манифесты из источника |
| helm-controller | устанавливает и обновляет Helm-релизы |
| GitRepository | описание репозитория, за которым следит Flux |
| Kustomization (Flux) | «применить этот путь из этого источника» |
| kustomization.yaml | файл Kustomize, собирающий YAML в набор (не то же самое, что Flux Kustomization) |
| HelmRepository | описание, откуда брать Helm-чарты (в том числе OCI-реестр) |
| HelmRelease | описание Helm-релиза для helm-controller |
| OCI-реестр | хранилище артефактов, в том числе Helm-чартов, как реестр образов |
| reconcile | цикл сверки желаемого с фактическим и исправления разницы |
| drift (дрейф) | расхождение кластера с git из-за ручных правок |
| prune | удаление из кластера ресурсов, которых больше нет в git |
| dependsOn | «применяй этот слой только после того, как заданный слой стал Ready» |
| bootstrap | однократная установка Flux в кластер вместе с записью его манифестов в git |
| deploy key | ключ доступа к одному репозиторию |
| kubeconfig | файл с адресом кластера и учётными данными |
| git revert | коммит, отменяющий изменения другого коммита, без переписывания истории |
| Ready | статус объекта Flux: последняя сверка прошла успешно (`True`), с ошибкой (`False`) или идёт (`Unknown`) |
| ревизия (revision) | какой коммит git сейчас применён, например `main@sha1:a1b2c3d4` |
| interval | как часто контроллер перечитывает источник и сверяет |
| suspend / resume | поставить объект Flux на паузу / снять паузу (resume сразу затирает ручные правки) |
| webhook | звонок от GitHub в Flux о новом коммите, чтобы не ждать таймера |
| remediation | политика Flux при неудачном Helm-обновлении: сколько повторять и откатывать ли |
| retries exhausted | попытки кончились, Flux ждёт, пока ты исправишь причину |
| защита ветки (branch protection) | запрет пушить в `main` напрямую: только через PR с ревью и зелёными проверками |
| инвентарь (inventory) | список объектов, которые создал слой `Kustomization`, по нему работает prune |
| агент | программа, постоянно работающая внутри кластера (здесь Flux) |
| продакшен | боевая среда, которой пользуются реальные пользователи |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- Flux v2.9.5, Argo CD v3.5.3 (только необязательный раздел), Envoy Gateway v1.9.2, External Secrets Operator v2.11.0, Vault v2.1.1, Helm v4.3.0, kind v0.33.0, чарт `notes` 0.4.0 (appVersion 0.7.0): версии из курса, кластер и Flux в этой редакции не запускались, вывод команд сверен по документации и предыдущей редакции.
- Чарт Vault 0.34.1 проверен по индексу чартов HashiCorp, образ Vault закреплён тегом 2.1.1 (как в уроке 9.1).
- Манифесты Flux и `break.sh`: не прогонялись, `break.sh` проверен `shellcheck` и чтением.

## Итог урока: ты умеешь

- [ ] умею объяснить разницу push и pull, декларативного и императивного подхода и правила GitOps
- [ ] умею назвать контроллеры Flux и цепочку GitRepository, Kustomization, HelmRelease
- [ ] умею установить flux CLI со сверкой SHA256 и выполнить `flux bootstrap github`
- [ ] умею разложить репозиторий на `clusters`, `infrastructure`, `apps` и связать слои через `dependsOn`
- [ ] умею описать приложение как `HelmRelease` из OCI-чарта и менять его через git
- [ ] умею показать drift и объяснить, почему ручные правки затираются
- [ ] умею откатить плохой релиз через `git revert` и знаю, когда нужен `--reset`
- [ ] умею диагностировать сбой цепочкой `flux get all`, `flux logs`, `kubectl describe`

**Дальше:** [Урок 9.4: cert-manager: TLS-сертификаты автоматически](04-cert-manager-tls.md)
