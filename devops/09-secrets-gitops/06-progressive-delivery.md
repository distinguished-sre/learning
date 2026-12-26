---
layout: lesson
title: "Canary и откат по метрикам: Argo Rollouts"
topic: 9
lesson: "9.6"
time: "3 ч"
---

## Зачем это нужно

Обычная выкатка в Kubernetes (`RollingUpdate`, [урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)) заменяет поды по одному и смотрит только на пробы готовности. Новая версия может отвечать 200 на `/readyz` и отдавать 500 на 30% запросов, а Kubernetes спокойно докатит её на 100% трафика. На графике это выглядит так:

<div class="viz" data-viz="chart" data-level="danger" data-type="line" data-x="25,50,75,100" data-series='[{"name":"Ошибки 5xx у пользователей","unit":"%","values":[8,15,23,30]},{"name":"Пробы готовности (сбои)","unit":"%","values":[0,0,0,0]}]' data-x-label="Доля подов с новой версией, %" data-y-label="Доля ошибок" data-unit="%" data-explain="Около 30% ответов новой версии отдают 500, а проба /readyz остаётся зелёной на всех шагах."></div>

Я такое называю «релиз прошёл зелёным»: пробы в порядке, а пользователи уже пишут в поддержку.

Canary (канареечный релиз) даёт новой версии малую долю трафика, сравнивает метрики и решает: продолжать или откатывать. **Argo Rollouts** это программа для Kubernetes, которая делает это сама: вместо Deployment ведёт новую версию по шагам, описанным в YAML, и сверяется с Prometheus. Без неё всё это решает человек, глядя на графики.

Шаг проекта: «Заметки» выкатываются как `Rollout` (замена Deployment с шагами и проверками) с шагами 10/30/60/100% и анализом доли ошибок. Плохую версию мы изображаем настройкой: тот же образ 0.7.1 с `FAIL_RATE: "0.3"`, и она откатывается сама. Состояние после урока: app v7.1, образ 0.7.1, тег git `v0.7.1`, чарт 0.5.0.

## Что нужно знать

- [Урок 5.7: пробы, ресурсы, выкатки](../05-kubernetes/07-probes-resources-rollouts.md): `RollingUpdate`, `maxUnavailable`, `kubectl rollout undo`.
- [Урок 5.4: Gateway API](../05-kubernetes/04-ingress-gateway.md): `HTTPRoute`, `backendRefs` с весами.
- [Урок 5.9: Helm](../05-kubernetes/09-helm.md): шаблоны чарта, `values.yaml`, `helm template`.
- [Урок 8.3: PromQL](../08-observability/03-promql.md): язык запросов к метрикам: `rate` (скорость роста счётчика в секунду), доля ошибок, recording rules (запрос, результат которого сохраняется как новая метрика).
- [Урок 8.9: мониторинг в Kubernetes](../08-observability/09-k8s-monitoring.md): Prometheus (система, которая собирает и хранит метрики) в namespace `monitoring`, ServiceMonitor (описание, откуда Prometheus должен собирать метрики приложения).
- [Урок 9.3: GitOps с Flux](03-gitops-flux.md): релиз чарта идёт через git.
- [Урок 9.5: CloudNativePG](05-cnpg.md): БД, с которой работает каждая версия приложения.

## Картина целиком

В шахты брали канарейку: она чувствительнее людей к газу, и если затихала, шахтёры уходили. Здесь так же: маленькая часть запросов пробует новую версию, а автоматика следит. Всё в порядке: порция растёт. Нет: новую версию убирают, пока не пострадали остальные. Только пострадавший запрос, в отличие от канарейки, можно повторить.

```mermaid
flowchart TD
    %% look net: GW S1 | warn: S2 | watch: P AR
    GW["Gateway<br>точка входа, урок 5.4"] -->|"HTTPRoute: вес 90"| S1["Service notes<br>поды версии 0.7.0"]
    GW -->|"HTTPRoute: вес 10"| S2["Service notes-canary<br>поды версии 0.7.1"]
    S2 -->|"метрики"| P["Prometheus"]
    AR["AnalysisRun<br>запрос каждые 30 секунд"] -->|"доля ошибок canary"| P
    AR -->|"в норме: веса 30, 60, 100"| GW
    AR -->|"плохо: вес 0, всё на stable"| GW
```

Gateway раздаёт трафик по весам из `HTTPRoute` (правила «какой Service сколько получит»), а Argo Rollouts двигает эти веса по шагам. `AnalysisRun` (разовая проверка «метрики в норме?») спрашивает Prometheus про ошибки у подов новой версии. Git остаётся источником правды: новую версию выкатываешь коммитом.

## Теория

### Почему обычной выкатки мало

`RollingUpdate` создаёт под новой версии, ждёт успешную readiness-пробу, гасит один старый и так далее. Решение принимается по одному сигналу: проба ответила 200. Что происходит с настоящими запросами, Kubernetes не смотрит, а откат делается руками: `kubectl rollout undo`.

Посчитаем на «Заметках». Версия 0.7.1 отвечает на `/readyz` кодом 200, но 30% запросов `GET /notes` заканчиваются 500. В 12:00 стартует выкатка, в 12:01 оба пода новые, пробы зелёные. Узнаёшь ты о беде в 12:10 из алерта по доле 5xx ([урок 8.5](../08-observability/05-alertmanager.md)), ищешь причину и откатываешь: около 15 минут ущерба на всех пользователей. Canary на 10% за те же 15 минут задел бы десятую часть, а автоматический откат сократил бы окно до пары минут.

> **Прикинь сам:** на «Заметки» приходит 600 запросов в минуту, плохая версия падает на 30% запросов. Сколько запросов в минуту падает при выкатке на 100% и сколько при canary на 10%?
{: .predict}

При 100% это 180 ошибок в минуту. При 10% на плохую версию идёт 60 запросов, и падает 18.

Осторожно: зелёная проба проверяет только то, что ты в неё заложил. Наш `/readyz` на `/notes` вообще не смотрит.

> **Главное:** `RollingUpdate` отвечает на вопрос «запустился ли под», а не «хорошо ли отвечает новая версия», поэтому плохая версия доезжает до 100%.
{: .key}

### Стратегии релизов

Заменить старую версию новой можно по-разному, и у каждого способа своя цена.

| Стратегия | Как работает | Плюс | Минус |
|---|---|---|---|
| Recreate | Остановить старое, запустить новое | Просто, нет смеси версий | Простой |
| Rolling | Поды заменяются по одному | Без простоя, из коробки | Смотрит только пробы, откат вручную |
| Blue/green | Рядом полная копия новой версии, трафик переключается разом | Мгновенный откат | Двойные ресурсы, весь трафик сразу |
| Canary | Новая версия получает 10%, 30%, ... | Ошибку видит малая доля | Нужны хорошие метрики и трафик |
| Shadow | Копия трафика уходит на новую версию, ответы выбрасываются | Проверка без риска для ответов | Сложно с записью в БД |

Recreate берут, когда простой допустим или две версии нельзя запускать вместе. Blue/green это второй мост рядом с первым, на который переводят все машины разом, а canary пускает туда сначала 10%. Shadow проверяет новую версию на настоящих запросах, но опасен, если она пишет в базу или шлёт письма: побочные эффекты будут настоящими.

Есть соседний приём, **feature flag** (переключатель функции): код уже в проде, но функция выключена, и её включают сначала 1% пользователей. Canary защищает от плохого кода, флаг от плохой идеи.

По цене на 4 подах: blue/green на время релиза требует 8, canary на первом шаге 4 стабильных и 1 новый. Rolling обходится четырьмя и одним запасным (`maxSurge`, [урок 5.7](../05-kubernetes/07-probes-resources-rollouts.md)).

> **Прикинь сам:** у сервиса 10 подов. Сколько подов нужно при blue/green, сколько при canary на шаге 10% и сколько в конце canary, когда вес дошёл до 100%?
{: .predict}

Blue/green держит две копии: 20 подов. Canary на 10%: 11. Но на 100% Argo Rollouts по умолчанию доводит canary до полного числа подов, пока stable ещё жив, и пик снова 20. Настройки `setCanaryScale` (число canary-подов отдельно от веса) и `dynamicStableScale` (уменьшать stable по мере роста canary) держат пик около 11.

Осторожно: в rolling и canary новые поды появляются постепенно, но rolling двигает число подов, а canary долю трафика.

> **Главное:** blue/green меняет всё разом и просит двойных ресурсов, canary растит долю трафика по шагам и просит хороших метрик.
{: .key}

> **Проверь понимание:** у тебя два пода, а новой версии хочется отдать ровно 10% трафика. Почему `RollingUpdate` этого не умеет?

<details markdown="1">
<summary>Ответ</summary>

Он управляет числом подов: из двух минимальный шаг 50%, а Service раскидывает запросы по подам примерно поровну. Долю трафика задаёт маршрутизатор: Gateway API с весами или service mesh.

</details>

### Доля трафика: Service, вес и HTTPRoute

Service ([урок 5.3](../05-kubernetes/03-services-dns.md)) раскидывает запросы по подам примерно поровну, поэтому долю там меняют только целыми подами. А `HTTPRoute` даёт каждому Service в `backendRefs` вес (`weight`), и доля равна весу, делённому на сумму весов. От числа подов она не зависит.

```yaml
backendRefs:
  - name: notes          # стабильная версия
    port: 8080
    weight: 90
  - name: notes-canary   # новая версия
    port: 8080
    weight: 10
```

Здесь на canary идёт 10 / (90 + 10) = 10%, из 1000 запросов в минуту около 100. Важно отношение, а не сами числа: веса 3 и 1 дают 25%. Второй Service, `notes-canary`, нужен, чтобы у новой версии был свой адрес: его селектор смотрит на новые поды, а `notes` на стабильные.

> **Прикинь сам:** веса 20 и 5. Какая доля трафика у второго Service?
{: .predict}

5 / 25 = 20%.

Осторожно: вес это не проценты. Веса 10 и 1 дают 90,9% и 9,1%.

> **Главное:** доля трафика равна весу, делённому на сумму весов, и от числа подов не зависит.
{: .key}

### Как устроен Argo Rollouts

Чек-лист «дай 10%, подожди минуту, проверь ошибки, дай 30%» выполняет контроллер Argo Rollouts (проект CNCF). Контроллер это программа, которая приводит систему к описанному, как оператор из [урока 9.5](05-cnpg.md), а свои типы объектов он добавляет через CRD. Нам нужны три:

- `Rollout` заменяет `Deployment`: шаблон пода тот же, но вместо `strategy` как у Deployment блок `canary` или `blueGreen` с шагами.
- `AnalysisTemplate` описывает проверку: запрос к метрике и условия успеха и провала.
- `AnalysisRun` контроллер создаёт на каждый релиз, в нём результат.

Под капотом два ReplicaSet (набор одинаковых подов): stable (проверенная версия) и canary (новая). Для трафика нужны два Service и плагин маршрутизации, который двигает веса в `HTTPRoute`. Без плагина Rollouts умеет менять только число подов.

```mermaid
flowchart TD
    %% look file: G R | watch: C | net: H | ok: A | warn: B
    G["git: values.yaml<br>тег 0.7.1"] -->|"Flux применяет"| R["Rollout notes<br>шаги 10/30/60/100 + анализ"]
    R --> C["Контроллер Argo Rollouts"]
    C --> A["ReplicaSet notes-hash A<br>stable, 0.7.0"]
    C --> B["ReplicaSet notes-hash B<br>canary, 0.7.1"]
    C -->|"плагин Gateway API"| H["HTTPRoute<br>веса stable и canary"]
```

Хеш в имени пода (`notes-<hash>-abcde`) это `pod-template-hash`, свой у каждой версии шаблона. По нему потом отличают canary от stable.

У анализа три исхода, и по ним понятно, почему релиз стоит или откатился:

| Состояние | Когда бывает | Что делает релиз |
|---|---|---|
| `Successful` | условие выполнено | идёт к следующему шагу |
| `Failed` | превышен `failureLimit` | прерывается (abort), трафик возвращается на stable |
| `Inconclusive` («неопределённо») | вычислить не удалось: нет данных, пустой ответ | замирает и ждёт человека |

Вот шаги `10, pause 60s, 30, pause 60s, 60, pause 60s, 100` по времени:

| Момент | Что делает контроллер | Вес canary |
|---|---|---|
| 0:00 | поднимает canary-ReplicaSet, создаёт `AnalysisRun` | 0 |
| 0:05 | `setWeight: 10`, пауза 60 с (в нашем шаблоне первая проверка через минуту после старта анализа) | 10 |
| 1:05 | `setWeight: 30` | 30 |
| 2:05 | `setWeight: 60` | 60 |
| 3:05 | `setWeight: 100`, canary становится stable | 100 |

Здоровый релиз занимает около трёх минут. Скажет анализ `Failed` на любой минуте, и контроллер вернёт вес 0.

> **Прикинь сам:** шаги `20, pause 90s, 50, pause 90s, 100`. Через сколько секунд после выхода на 20% canary получит 100%, если анализ ни разу не провалится?
{: .predict}

Две паузы по 90 секунд, итого 180 секунд, плюс секунды на переключения.

> **Главное:** `Rollout` ведёт трафик по шагам, `AnalysisRun` даёт оценку, а решает контроллер Argo Rollouts: Prometheus лишь отвечает на запрос, Kubernetes выполняет.
{: .key}

> **Проверь понимание:** что произойдёт с трафиком, когда `AnalysisRun` перешёл в `Failed` на шаге 30%?

<details markdown="1">
<summary>Ответ</summary>

Вес canary в `HTTPRoute` вернётся в 0, весь трафик пойдёт на stable. Canary-поды уменьшатся по `abortScaleDownDelaySeconds`, Rollout получит статус `Degraded`. Для новой попытки с исправлением нужна новая ревизия пода.

</details>

### Какую метрику проверять

Плохой запрос даёт ложное «всё в порядке», и это хуже, чем никакой проверки. Классика: смотреть долю ошибок всего сервиса. Стабильные поды ошибок не дают и «разбавляют» картину.

Canary с весом 10% и `FAIL_RATE=0.3`. За минуту 1000 запросов: 900 на stable без ошибок, 100 на canary, из них 30 ошибок. По всему сервису это 30 / 1000 = 3%, ниже порога 5%, и плохая версия проходит. Только по canary это 30 / 100 = 30%.

<div class="viz" data-viz="chart" data-level="warning" data-focus="Только canary" data-type="bar" data-x="Весь сервис,Только canary" data-series='[{"name":"Доля ошибок","unit":"%","values":[3,30]}]' data-x-label="Что считаем" data-y-label="Доля ошибок" data-unit="%" data-explain="Общий график сбой не заметил, график canary заметил. Порог 5%. Общая доля 3% его не пробивает и плохая версия проходит. Доля одних только canary-подов 30% его пробивает."></div>

Поэтому запрос строят только по подам canary: в их именах хеш шаблона, и Rollouts подставляет его в аргумент анализа. Recording rule `notes:http_errors:ratio5m` из [урока 8.3](../08-observability/03-promql.md) годится для алертов на весь сервис, а здесь берём сырую метрику с фильтром по `pod`:

```text
(sum(rate(notes_http_requests_total{namespace="notes",pod=~"notes-<hash>-.*",status=~"5.."}[2m])) or vector(0))
/
sum(rate(notes_http_requests_total{namespace="notes",pod=~"notes-<hash>-.*"}[2m]))
```

- `rate(...[2m])`: запросов в секунду за последние 2 минуты;
- `status=~"5.."`: коды, начинающиеся с 5;
- `pod=~"notes-<hash>-.*"`: только поды с этим хешем;
- `or vector(0)`: если ошибок не было и числитель пуст, подставить ноль;
- деление даёт долю ошибок от 0 до 1.

Окно это компромисс. Пятиминутное медленнее замечает всплеск. Слишком короткое, меньше двух-трёх интервалов сбора (scrape, как часто Prometheus опрашивает `/metrics`), даёт одну-две точки и шумит. При сборе раз в 15 секунд окно 2 минуты это около 8 точек.

И пустой ответ не должен считаться ни успехом, ни провалом, поэтому оба условия проверяют длину:

```text
successCondition: len(result) > 0 && result[0] < 0.05    # успех, только если данные есть и ошибок мало
failureCondition: len(result) > 0 && result[0] >= 0.05   # провал, только по настоящему числу
```

Пустой ответ не подходит ни под одно условие, и получается `Inconclusive`. Без проверки длины контроллер не смог бы взять `result[0]` и выдал бы ошибку измерения.

> **Прикинь сам:** на canary пришло 200 запросов, 6 закончились ошибкой. Какая доля ошибок и пройдёт ли она порог 5%?
{: .predict}

6 / 200 = 3%, порог не превышен.

> **Главное:** считай ошибки только по подам canary, окно бери около 2 минут, а в условиях проверяй `len(result) > 0`: нет данных и нет ошибок разные вещи.
{: .key}

<details markdown="1">
<summary>Для любопытных: вторая метрика, задержка p95</summary>

Доля ошибок ловит только «500», а версия может отвечать 200, но втрое медленнее. Тогда в тот же `AnalysisTemplate` добавляют вторую метрику: задержку p95 (95% запросов быстрее этого значения) по подам canary. Сравнивают её не с абсолютным числом, а с текущей задержкой stable, например «не хуже чем в 1,3 раза»: у сервиса бывают медленные часы, и фиксированный порог либо ложно срабатывает, либо молчит. В практике ограничиваемся долей ошибок.

</details>

### Метрики приложения и откуда в Prometheus берётся метка `pod`

Приложение отдаёт на `/metrics` счётчики ([урок 8.2](../08-observability/02-prometheus-basics.md)), например `notes_http_requests_total{method="GET",path="/notes",status="500"} 42`. Метки `method`, `path`, `status` ставит приложение. А `namespace`, `pod`, `service` добавляет Prometheus при сборе через `ServiceMonitor` ([урок 8.9](../08-observability/09-k8s-monitoring.md)): он знает, из какого пода забрал данные.

Пусть `notes-7d9f-abcde` это stable, а `notes-5b4c-xyz12` это canary. В Prometheus три ряда:

```text
notes_http_requests_total{pod="notes-7d9f-abcde",status="200"}  1800
notes_http_requests_total{pod="notes-5b4c-xyz12",status="200"}   140
notes_http_requests_total{pod="notes-5b4c-xyz12",status="500"}    60
```

Фильтр `pod=~"notes-5b4c-.*"` берёт два нижних: 60 / (140 + 60) = 30%. Без фильтра прибавятся 1800 успешных: 60 / 2000 = 3%, то самое разбавление.

> **Прикинь сам:** добавили четвёртый ряд: stable-под с `status="500"` и значением 20. Как изменится доля ошибок у canary?
{: .predict}

Никак: фильтр по `pod` берёт только canary.

Счётчик накапливается с запуска пода, поэтому в анализе его всегда берут через `rate`.

> **Главное:** метки `method`, `path`, `status` ставит приложение, а `pod` и `namespace` добавляет Prometheus, и по `pod` отделяют canary от stable.
{: .key}

> **Проверь понимание:** в запросе анализа опечатка: `namespace="note"` вместо `"notes"`. Какой статус получит `AnalysisRun` и почему не `Failed`?

<details markdown="1">
<summary>Ответ</summary>

`Inconclusive`. Запрос ничего не находит, а на пустом ответе не выполняется ни одно условие. `Failed` бывает, только когда число получено и оно плохое.

</details>

### Теги образов и версии: почему плохая версия не должна получить тот же тег

Тег (`notes:0.7.1`) это ярлык на образ в реестре, и в ghcr.io его можно переназначить на другой образ. Поэтому мы не берём «плавающий» `latest`, а тег версии по правилу процесса считаем неизменяемым (immutable). Жёстко образ фиксирует его хеш (digest), про это в [уроке 9.7](07-platform-review.md). В git ставим тег `v0.7.1` на коммит, из которого собран образ `0.7.1`. Нашёл ошибку в 0.7.1, выпускай 0.7.2.

Нарушишь правило, и будет так. Ты исправил код и собрал образ под тем же 0.7.1. Политика `IfNotPresent` («тянуть образ, только если его нет на узле») оставит на узле старый, а Rollout не увидит изменений в шаблоне пода и релиз не начнёт. И ты долго ищешь, почему «не выкатывается».

> **Прикинь сам:** после правки кода образ с тем же тегом 0.7.1 запушен в реестр. На каком из двух узлов поды получат новый код: где 0.7.1 уже скачан или где ещё нет?
{: .predict}

Только на втором. В кластере окажутся два разных образа под одним тегом.

> **Главное:** тег версии мы считаем неизменяемым: исправление выходит под новым тегом, а надёжно образ фиксирует digest.
{: .key}

### Откат и GitOps: кто прав, git или кластер

По [уроку 9.3](03-gitops-flux.md) git это истина, и Flux возвращает кластер к нему. А Rollouts откатывает версию сам. Конфликта нет: откат не меняет манифест `Rollout`. В git и в кластере записана та же новая (плохая) версия, просто контроллер держит canary в состоянии abort и весь трафик идёт на stable.

Зоны разные: Flux отвечает за то, что записано в git, Rollouts за то, как это выкатывается. Поэтому abort это временная защита, а исправляет дело только коммит: `git revert` или новый тег с исправлением. Пока плохая версия в git, перезапуск Rollout начнёт её выкатку заново.

> **Главное:** abort защищает пользователей сейчас, а навсегда версию убирает только коммит в git.
{: .key}

> **Проверь понимание:** Rollout откатился сам. Что нужно сделать в git?

<details markdown="1">
<summary>Ответ</summary>

Вернуть предыдущую версию или выпустить исправленную новым тегом, иначе в git так и останется плохая.

</details>

### Откат и база данных: как не сломать схему

Откат кода возвращает старую программу, а таблицы остаются такими, какими их оставила новая. Старая программа ищет колонку там, где её уже нет.

Спасают миграции в стиле expand/contract (расширить, потом сузить): тогда соседние версии совместимы. Скажем, колонку `text` хотим переименовать в `body`. Одной командой `ALTER TABLE notes RENAME COLUMN text TO body` так делать нельзя: старый код её не найдёт. Правильно так:

1. Релиз N. Добавляем `ADD COLUMN body`, код пишет в обе колонки, читает `text`.
2. Заполнение (backfill): старые значения копируют в `body` пачками, чтобы не держать долгую блокировку: `UPDATE notes SET body = text WHERE body IS NULL AND id BETWEEN 1 AND 10000`, потом следующий диапазон. `select count(*) from notes where body is null` должен дать 0, иначе следующий релиз прочитает у старых заметок пустоту.
3. Релиз N+1. Код читает `body`, пишет в обе.
4. Релиз N+2. Выполняем `DROP COLUMN text`.

> **Прикинь сам:** откуда в этой схеме откат уже небезопасен?
{: .predict}

С N+1 на N откатиться можно: `text` на месте. С N+2 на N+1 нельзя: колонка удалена, а код N+1 ещё пишет в неё. Поэтому `DROP` делают, когда уверены, что назад не пойдут.

> **Главное:** откат кода не откатывает схему БД, поэтому миграции делают в три релиза с заполнением между ними: добавить, заполнить и перейти, удалить.
{: .key}

### Шаги, паузы и команды управления релизом

Список `steps` выполняется сверху вниз:

- `setWeight: N` направляет N% трафика на canary;
- `pause: {duration: 60s}` ждёт 60 секунд, в это время работает анализ;
- `pause: {}` ждёт без таймера, пока человек не скажет «продолжай».

Управляют релизом командами `kubectl argo rollouts` (плагин для `kubectl`, поставишь в задании 1):

| Команда | Что делает |
|---|---|
| `get rollout notes -w` | показать состояние и следить за ним |
| `promote notes` | снять паузу и идти дальше; `--full` пропустить остальные шаги |
| `abort notes` | прервать релиз, вернуть весь трафик на stable |
| `retry rollout notes` | повторить прерванный релиз после `abort` |
| `undo notes` | вернуть предыдущую ревизию новой выкаткой |

Для критичного сервиса после `setWeight: 30` ставят `pause: {}`: релиз встанет в `Paused`, ты смотришь Grafana и делаешь `promote`. Забыл про такую паузу, и релиз будто «завис», а он ждёт тебя.

> **Прикинь сам:** в шагах `setWeight: 10`, `pause: {}`, `setWeight: 50`, `pause: {duration: 60s}`, `setWeight: 100`. Сколько раз релиз остановится и будет ждать тебя?
{: .predict}

Один, после 10%. Вторая пауза закончится сама.

> **Главное:** `pause: {}` ждёт человека и снимается командой `promote`, а `abort` возвращает трафик на stable.
{: .key}

### Права контроллера и плагин маршрутизации

Бывает так: canary-поды созданы, а трафика на них нет. Первым делом я смотрю не шаги, а права. Веса в `HTTPRoute` меняет плагин от имени контроллера, а в Kubernetes на любое действие нужны права (RBAC, права по ролям).

Контроллер работает под ServiceAccount `argo-rollouts`, и стандартная установка не даёт ему прав на `httproutes` из группы `gateway.networking.k8s.io`. Поэтому мы добавляем `ClusterRole` (действия `get`, `list`, `watch`, `update`, `patch` на `httproutes`) и `ClusterRoleBinding` (привязка роли к учётной записи). Сам плагин это исполняемый файл, который контроллер скачивает при старте по адресу из ConfigMap `argo-rollouts-config`.

Без прав вес остаётся `100/0`, а в событиях Rollout видно `forbidden`. На canary нет трафика, поэтому анализ получает пустой результат и уходит в `Inconclusive`. Симптом далеко от причины, так что при сбое весов смотри логи контроллера: `kubectl -n argo-rollouts logs deploy/argo-rollouts`. Там же видна ошибка загрузки плагина.

> **Главное:** вес двигает плагин от имени контроллера, и без прав на `httproutes` релиз «идёт», а трафика на canary нет.
{: .key}

### Нагрузка: почему без трафика canary слеп

Доля ошибок это «ошибки разделить на запросы». Если за окно к canary не пришло ни одного запроса, деление даёт пустой результат (серий нет) или `NaN` (серии есть, но счётчики не растут). Ни то ни другое не подходит под условия, и получается `Inconclusive`.

А на малом числе запросов решает случай. Сервис получает 2 запроса в секунду, на canary 10% это 24 запроса за 2 минуты. Две ошибки из них дают 8,3% и проваливают порог 5%, хотя настоящая доля может быть 1%. В нашем уроке нагрузка 10 запросов в секунду, на canary 120 за две минуты: шум приемлем.

> **Прикинь сам:** общая нагрузка 5 запросов в секунду, на canary вес 20%. Сколько запросов получит canary за окно 2 минуты?
{: .predict}

Один запрос в секунду, за 120 секунд 120. Одна случайная ошибка даст меньше 1%.

При малом трафике увеличивают окно, добавляют синтетические запросы (фоновые проверочные) или ставят порог по числу ошибок.

> **Главное:** без запросов на canary доля ошибок не вычисляется, а на малом трафике шумит, поэтому canary нужна нагрузка.
{: .key}

## Практика

Ты в кластере `kind-notes` ([урок 5.1](../05-kubernetes/01-why-k8s-cluster.md)), в namespace (логическая «папка» ресурсов) `notes`. Prometheus из 8.9 работает в ns `monitoring`, приложение публикуется через Gateway `notes-gw`, релиз чарта идёт из git через Flux.

Стек мониторинга из 8.9 ставился командами, а не через git, поэтому в кластере, пересозданном в уроке 9.3, его может не быть. Проверь `kubectl get pods -n monitoring`: если пусто, повтори задание 1 урока [8.9](../08-observability/09-k8s-monitoring.md) до начала этого урока.

> **Проходил уроки 9.3 и 9.5 до 26 декабря 2026?** Проверь `helm/notes/templates/networkpolicy.yaml`: нужны вход из `monitoring`, порты 53 для DNS и выход к `cnpg.io/cluster: notes-db`. Если чего-то нет, добавь по урокам [9.3](03-gitops-flux.md) и [9.5](05-cnpg.md), а новая версия чарта из этого урока это подхватит. Иначе Prometheus не соберёт метрики, и анализ canary закончится статусом `Inconclusive`.

### Если у тебя 8 ГБ

Оставь `replicaCount: 2` и не запускай Grafana (`kubectl -n monitoring scale deploy -l app.kubernetes.io/name=grafana --replicas=0`). Canary работает по весам трафика, а не по числу подов, поэтому двух реплик достаточно. Не держи CNPG с двумя инстансами одновременно с этим уроком: `instances: 1`.

### Задание 1. Ставим Argo Rollouts и плагин Gateway API

**Цель:** контроллер Argo Rollouts работает и умеет менять веса в `HTTPRoute`.

**Предскажи:** контроллеру нужно менять `HTTPRoute`. Хватит ли ему прав из стандартной установки? Что произойдёт, если нет?

<details markdown="1">
<summary>Ответ</summary>

Не хватит: в стандартной установке нет прав на ресурсы `gateway.networking.k8s.io`. Контроллер запустится, но при первой попытке сдвинуть вес выдаст ошибку `forbidden` в событиях Rollout, и релиз застрянет на первом шаге.

</details>

**Шаги:**

1. Установи контроллер из манифеста релиза v1.10.0 в ns `argo-rollouts`. Команда `kubectl apply -n ... -f <URL>` применяет YAML прямо по ссылке; `create namespace` создаёт namespace для контроллера.
2. Добавь плагин в ConfigMap контроллера. Версия плагина `argoproj-labs/rollouts-plugin-trafficrouter-gatewayapi` закреплена: v0.17.0 (проверена на странице релизов проекта), она идёт в `PLUGIN_VERSION`.
3. Выдай права на `httproutes`. Команды `kubectl apply -f - <<YAML ... YAML` читают манифест, записанный сразу под командой: если после `<<` стоят кавычки (`<<'YAML'`), shell ничего в тексте не подставляет, а без кавычек подставляет переменные вроде `${PLUGIN_VERSION}`; поэтому первая команда без кавычек, вторая с ними. `export PLUGIN_VERSION=...` сохраняет версию в переменной окружения, чтобы shell подставил её в ссылку.

```bash
# Контроллер Argo Rollouts фиксированной версии
kubectl create namespace argo-rollouts
kubectl apply -n argo-rollouts \
  -f https://github.com/argoproj/argo-rollouts/releases/download/v1.10.0/install.yaml

# Версия плагина закреплена, при обновлении смотри страницу релизов проекта
export PLUGIN_VERSION="v0.17.0"

# Регистрируем плагин: контроллер скачает бинарник при старте
kubectl apply -f - <<YAML
apiVersion: v1
kind: ConfigMap
metadata:
  name: argo-rollouts-config
  namespace: argo-rollouts
data:
  trafficRouterPlugins: |-
    - name: "argoproj-labs/gatewayAPI"
      location: "https://github.com/argoproj-labs/rollouts-plugin-trafficrouter-gatewayapi/releases/download/${PLUGIN_VERSION}/gatewayapi-plugin-linux-amd64"
YAML

# Права контроллера на HTTPRoute
kubectl apply -f - <<'YAML'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: argo-rollouts-gatewayapi
rules:
  - apiGroups: ["gateway.networking.k8s.io"]
    resources: ["httproutes"]
    verbs: ["get", "list", "watch", "update", "patch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: argo-rollouts-gatewayapi
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: argo-rollouts-gatewayapi
subjects:
  - kind: ServiceAccount
    name: argo-rollouts
    namespace: argo-rollouts
YAML

# Перезапуск, чтобы контроллер прочитал ConfigMap
kubectl -n argo-rollouts rollout restart deploy/argo-rollouts
kubectl -n argo-rollouts rollout status deploy/argo-rollouts
```

Теперь плагин для командной строки: он добавляет команду `kubectl argo rollouts ...`. Три шага: скачать бинарник со страницы релиза v1.10.0, сделать его исполняемым (`chmod +x`), положить в каталог из `PATH`. Потом проверка версии:

```bash
curl -fsSL -o kubectl-argo-rollouts \
  https://github.com/argoproj/argo-rollouts/releases/download/v1.10.0/kubectl-argo-rollouts-linux-amd64
chmod +x kubectl-argo-rollouts
mkdir -p ~/.local/bin && mv kubectl-argo-rollouts ~/.local/bin/
kubectl argo rollouts version
```

Каталог `~/.local/bin` должен быть в `PATH`: проверь `echo $PATH`, и если его там нет, добавь в `~/.bashrc` строку `export PATH="$HOME/.local/bin:$PATH"` и открой новый терминал. Сверь SHA256 скачанного файла с файлом контрольных сумм на той же странице релиза. Команда `version` печатает версию плагина (`kubectl-argo-rollouts: v1.10.0 ...`); если пишет `unknown command`, значит, файл не найден в `PATH`. На ARM (Apple Silicon, ВМ на ARM) замени `amd64` на `arm64` и в этом имени, и в `location` плагина выше: контроллер в kind-узле запускает бинарник той же архитектуры, что и хост.

**Что должно получиться:**

```text
deployment "argo-rollouts" successfully rolled out
```

и в логах контроллера видна загрузка плагина:

```bash
kubectl -n argo-rollouts logs deploy/argo-rollouts | grep -i plugin
```

```text
level=info msg="Downloading plugin argoproj-labs/gatewayAPI from: https://github.com/argoproj-labs/..."
```

**Как читать вывод:** строка `successfully rolled out` значит, что под контроллера перезапущен и готов. В логах ищем строку про загрузку плагина: она подтверждает, что контроллер прочитал ConfigMap. Текст лога у тебя может отличаться в деталях, важно слово `plugin` и отсутствие ошибок рядом с ним.

**Объясни себе:**
- Почему контроллеру, а не Kubernetes, нужны права на `HTTPRoute`?
- Что будет с трафиком, если контроллер Rollouts упадёт посреди релиза? Ответ: веса в `HTTPRoute` замирают на последнем значении (допустим, 30% на canary), новых шагов нет, анализ не идёт и автоматического отката тоже нет. Когда контроллер вернётся, он продолжит с того места, где остановился. Поэтому на состояние самого контроллера нужен алерт, иначе релиз тихо «застынет».

**Типичные ошибки:**
- `unable to load plugin ... 404 Not Found` в логах: неверный `PLUGIN_VERSION` или имя файла. Открой страницу релизов плагина и скопируй имя ассета дословно.
- Контроллер не стартует на Mac с Apple Silicon в kind: ассет плагина выбирается по архитектуре узла, вместо `gatewayapi-plugin-linux-amd64` нужен `gatewayapi-plugin-linux-arm64`.
- `Error from server (NotFound): namespaces "argo-rollouts" not found`: пропущен `kubectl create namespace`.

### Задание 2. Rollout, AnalysisTemplate и веса в чарте

Шаблоны ресурсов перенеси из примеров, сохранив согласованность имён Service и ссылок на них. Разбери шаги увеличения доли canary, запрос анализа и условие остановки; они определяют, что произойдёт с пользователями при плохом релизе. Все выражения Helm по памяти не нужны: результат проверь на хорошем и плохом релизе из следующего задания.

**Цель:** чарт 0.5.0 умеет выкатывать «Заметки» как `Rollout`, если `rollout.enabled=true`.

**Предскажи:** сколько `Service` и сколько `backendRefs` в `HTTPRoute` нужно для canary и какие у них веса до начала релиза?

<details markdown="1">
<summary>Ответ</summary>

Два Service (`notes` для stable, `notes-canary` для canary) и два `backendRef` в маршруте. Исходные веса: stable 100, canary 0. Плагин будет менять именно эти числа.

</details>

**Шаги:**

Два репозитория, не путай. Чарт лежит в репозитории кода `~/notes` (каталог `helm/notes`, [урок 5.9](../05-kubernetes/09-helm.md): `values.yaml` хранит настройки по умолчанию, `templates/` шаблоны, из которых Helm делает манифесты). А Flux читает репозиторий `~/notes-gitops` (файл `apps/notes/release.yaml`, [урок 9.3](03-gitops-flux.md)). Каталог `~/notes/gitops/` это только зеркало `notes-gitops` для основного репозитория курса: правки в нём кластер не видит. Поэтому порядок такой: чарт правим и публикуем из `~/notes`, значения для кластера правим в `~/notes-gitops`, а зеркало обновляем в конце (задание 4).

1. В `helm/notes/values.yaml` добавь блок (`Chart.yaml`: `version: 0.5.0`, `appVersion: "0.7.1"`):

```yaml
# Выкатка через Argo Rollouts вместо Deployment
rollout:
  enabled: false
  steps:
    - setWeight: 10
    - pause: {duration: 60s}
    - setWeight: 30
    - pause: {duration: 60s}
    - setWeight: 60
    - pause: {duration: 60s}
    - setWeight: 100
  analysis:
    prometheus: http://prometheus-operated.monitoring.svc:9090
    interval: 30s
    maxErrorRatio: 0.05
    failureLimit: 1
```

2. Вынеси шаблон пода из `deployment.yaml` в `_helpers.tpl` как `notes.podTemplate`, чтобы Deployment и Rollout брали один и тот же шаблон и не разошлись. Именованный шаблон (`define`) подключается функцией `include`, `nindent 4` добавляет отступ в 4 пробела. В шаблон входят метки, аннотация `checksum/config` (хеш ConfigMap: смена конфигурации, например `FAIL_RATE`, создаёт новую ревизию пода) и весь `spec` пода из `deployment.yaml`, вместе с настройками безопасности из [урока 5.12](../05-kubernetes/12-k8s-security.md): без них namespace с `restricted` не примет поды. Если в своём `deployment.yaml` ты добавлял что-то ещё, перенеси и это. Добавь в конец `helm/notes/templates/_helpers.tpl`:

{% raw %}
```yaml
{{- define "notes.podTemplate" -}}
metadata:
  labels:
    {{- include "notes.labels" . | nindent 4 }}
  annotations:
    checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
spec:
  serviceAccountName: {{ .Release.Name }}
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    runAsGroup: 10001
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: notes
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: [ALL]
      volumeMounts:
        - {name: tmp, mountPath: /tmp}
      image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
      imagePullPolicy: {{ .Values.image.pullPolicy }}
      ports:
        - name: http
          containerPort: 8080
      envFrom:
        - configMapRef:
            name: {{ .Release.Name }}-config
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
        {{- toYaml .Values.resources | nindent 8 }}
  volumes:
    - name: tmp
      emptyDir: {}
{{- end }}
```
{% endraw %}

В `templates/deployment.yaml` оставь начало как в 5.9 (`replicas`, `strategy`, `selector`), а блок `template:` замени вызовом шаблона и оберни весь файл условием: Deployment нужен, только когда Rollout выключен. Значения `config` (в том числе `FAIL_RATE`) попадают в ConfigMap, а из него в переменные окружения через `envFrom`, поэтому `config.FAIL_RATE: "0.3"` в values включает искусственные ошибки без пересборки образа:

{% raw %}
```yaml
{{- if not .Values.rollout.enabled }}
apiVersion: apps/v1
kind: Deployment
# ... metadata, replicas, strategy, selector как в уроке 5.9
spec:
  template:
    {{- include "notes.podTemplate" . | nindent 4 }}
{{- end }}
```
{% endraw %}

3. Создай `templates/rollout.yaml` (имя берём из `.Release.Name`, у нас это `notes`). Разбор: `replicas` число подов; `selector` какие поды считать своими; `template` шаблон пода (тот же, что у Deployment, подставляется из `notes.podTemplate`); `strategy.canary.stableService` и `canaryService` два Service; `trafficRouting.plugins` какой плагин двигает веса и в каком `HTTPRoute`; `analysis` фоновая проверка на всём протяжении релиза (`startingStep: 0` значит «с первого шага»), а её аргумент `canary-hash` получает хеш нового шаблона пода; `steps` список шагов из values. Конструкции `include`, `nindent`, `toYaml` это функции Helm: вставить именованный шаблон, добавить отступ, превратить значение в YAML:

{% raw %}
```yaml
{{- if .Values.rollout.enabled }}
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: {{ .Release.Name }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      app.kubernetes.io/name: notes
  template:
    {{- include "notes.podTemplate" . | nindent 4 }}
  strategy:
    canary:
      stableService: notes
      canaryService: notes-canary
      trafficRouting:
        plugins:
          argoproj-labs/gatewayAPI:
            httpRoute: notes
            namespace: {{ .Release.Namespace }}
      # Фоновый анализ идёт всё время релиза
      analysis:
        templates:
          - templateName: notes-error-ratio
        startingStep: 0
        args:
          - name: canary-hash
            valueFrom:
              podTemplateHashValue: Latest
      steps:
        {{- toYaml .Values.rollout.steps | nindent 8 }}
---
apiVersion: v1
kind: Service
metadata:
  name: notes-canary
spec:
  selector:
    app.kubernetes.io/name: notes
  ports:
    - port: 8080
      targetPort: 8080
{{- end }}
```
{% endraw %}

4. Создай `templates/analysistemplate.yaml`. Запрос считает долю ошибок только по подам canary. Разбор: `interval` как часто повторять запрос; `initialDelay: 60s` подождать минуту перед первой проверкой, пока у canary накопится трафик; `failureLimit` сколько неудачных проверок допустимо; `successCondition` и `failureCondition` условия успеха и провала (`result[0]` первое число из ответа Prometheus, `len(result) > 0` проверка, что ответ не пустой); `provider.prometheus` куда ходить. Странная запись из двойных фигурных скобок с обратными кавычками нужна, чтобы Helm не раскрыл `args.canary-hash` сам, а оставил Rollouts:

{% raw %}
```yaml
{{- if .Values.rollout.enabled }}
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: notes-error-ratio
spec:
  args:
    - name: canary-hash
  metrics:
    - name: error-ratio
      interval: {{ .Values.rollout.analysis.interval }}
      initialDelay: 60s
      failureLimit: {{ .Values.rollout.analysis.failureLimit }}
      # Пустой ответ (нет метрики) не подходит ни под одно условие: будет Inconclusive.
      # Ошибок нет -> числитель 0 (or vector(0)), запросов нет -> знаменатель пуст -> Inconclusive
      successCondition: len(result) > 0 && result[0] < {{ .Values.rollout.analysis.maxErrorRatio }}
      failureCondition: len(result) > 0 && result[0] >= {{ .Values.rollout.analysis.maxErrorRatio }}
      provider:
        prometheus:
          address: {{ .Values.rollout.analysis.prometheus }}
          query: |
            (sum(rate(notes_http_requests_total{namespace="notes",pod=~"notes-{{`{{args.canary-hash}}`}}-.*",status=~"5.."}[2m])) or vector(0))
            /
            sum(rate(notes_http_requests_total{namespace="notes",pod=~"notes-{{`{{args.canary-hash}}`}}-.*"}[2m]))
{{- end }}
```
{% endraw %}

5. В `templates/httproute.yaml` при `rollout.enabled` `backendRefs` содержит оба сервиса. Веса 100 и 0 это начальные значения, дальше их меняет плагин:

{% raw %}
```yaml
      backendRefs:
        - name: notes
          port: 8080
          weight: 100
        {{- if .Values.rollout.enabled }}
        - name: notes-canary
          port: 8080
          weight: 0
        {{- end }}
```
{% endraw %}

Осторожно с переходом с Deployment на Rollout. На учебном стенде мы просто включаем `rollout.enabled`: Helm удалит Deployment и создаст Rollout, на секунды-минуты поды перезапустятся, это допустимо. В проде так делать нельзя: у Argo Rollouts для безопасной миграции есть `workloadRef`. Rollout ссылается на существующий Deployment как на источник шаблона пода, новая выкатка идёт под управлением Rollout, а Deployment потом масштабируют в ноль (`scaleDown`), когда новый ReplicaSet уже обслуживает трафик. Так поды не пропадают одновременно.

6. Проверь шаблоны без установки. `sort | uniq -c` сортирует строки и считает одинаковые:

```bash
helm lint helm/notes
helm template notes helm/notes --set rollout.enabled=true | grep '^kind:' | sort | uniq -c
```

**Что должно получиться:**

```text
==> Linting helm/notes
1 chart(s) linted, 0 chart(s) failed
      1 kind: AnalysisTemplate
      1 kind: ConfigMap
      1 kind: HTTPRoute
      1 kind: NetworkPolicy
      1 kind: Rollout
      2 kind: Service
      1 kind: ServiceAccount
```

**Как читать вывод:** `0 chart(s) failed` значит, что чарт синтаксически корректен. Команда `helm template` только печатает манифесты, ничего не ставит; `grep '^kind:'` оставляет строки с типами объектов, `uniq -c` пишет слева, сколько раз тип встретился. Deployment в списке нет (его выключил `rollout.enabled`), два Service это `notes` и `notes-canary`. Если у тебя включён `externalSecret` по умолчанию, добавится ещё `ExternalSecret`. `helm lint` может добавить предупреждение `icon is recommended`, это не ошибка.

**Объясни себе:**
- Зачем в запросе `pod=~"notes-<hash>-.*"`, а не общая метрика сервиса?
- Зачем в условиях `len(result) > 0`? Что изменится на пустом ответе?

**Типичные ошибки:**
- `Error: template: notes/templates/analysistemplate.yaml: ... function "args" not defined`: Helm попытался раскрыть аргумент Rollouts как свой шаблон. Экранируй так, как показано выше (обратные кавычки внутри двойных фигурных скобок).
- `Error: unable to build kubernetes objects from release manifest: no matches for kind "Rollout" in version "argoproj.io/v1alpha1"`: CRD Argo Rollouts не установлены, вернись к заданию 1.

> Не уверен, что запрос анализа правильный? Вставь его в нейросеть и спроси, по каким подам он считает долю ошибок и что вернёт при пустом ответе. Сверь с разбором «ловушки разбавления» из теории: нейросети часто берут общую метрику сервиса.
{: .ai}

### Задание 3. Хороший и плохой релиз

**Цель:** увидеть, как версия проходит все шаги, а вторая, с ошибками, откатывается сама.

Сначала образ приложения. В `app.py` v7.1 появляется переменная `FAIL_RATE` (доля искусственных 500 на `GET /notes` и `POST /notes`; `/healthz`, `/readyz`, `/metrics` не затрагиваются). Суть изменения:

```python
# Доля искусственных ошибок, 0..1. Некорректное значение: ошибка и код 2
try:
    FAIL_RATE = float(os.environ.get("FAIL_RATE", "0"))
    if not 0 <= FAIL_RATE <= 1:
        raise ValueError
except ValueError:
    print("FAIL_RATE должен быть числом от 0 до 1", file=sys.stderr)
    sys.exit(2)


def should_fail():
    # Вызывается в начале обработки GET /notes и POST /notes
    return FAIL_RATE > 0 and random.random() < FAIL_RATE
```

Если `should_fail()` вернул `True`, обработчик отвечает 500 `{"error":"injected failure"}`. Полный файл: [эталон v7.1](https://github.com/distinguished-sre/learning/blob/main/devops/project/notes/versions/v7.1.py). Скопируй его в `~/notes/app.py` (в репозитории курса он лежит в `project/notes/versions/v7.1.py`).

Плохую версию мы изображаем настройкой, а не отдельным образом: образ остаётся один и тот же (0.7.1), а ошибки включает значение `FAIL_RATE: "0.3"` в values. Смена значения меняет ConfigMap, а значит и аннотацию `checksum/config`, шаблон пода становится новым, и Rollout начинает выкатку. Для контроллера это та же ситуация, что и с настоящей плохой версией.

**Предскажи:** версия с `FAIL_RATE=0.3` получает 10% трафика. Какая доля ошибок будет у сервиса в целом, и какая у canary-подов?

<details markdown="1">
<summary>Ответ</summary>

Примерно 3% у сервиса в целом (10% от 30%) и 30% у canary-подов. Порог 5% проходит общая метрика, но не проходит метрика canary. Поэтому мы смотрим на поды canary.

</details>

**Шаги:**

1. Собери образ, упакуй чарт и включи Rollout в git. `Dockerfile` и `requirements.txt` уже лежат в `~/notes` с прошлых уроков (`prometheus_client` добавил урок 8.2, пакеты `opentelemetry` урок 8.8), `docker run ... import` ниже проверит, что они попали в образ. Образ собираем локально и загружаем в узлы kind (`kind load docker-image`: узлы kind не видят Docker хоста). Имя образа то же, что в 9.3 (`ghcr.io/<логин>/notes`): тег есть на узле, а политика `IfNotPresent` из теории не заставит тянуть его из реестра. Это приём стенда; в [уроке 9.7](07-platform-review.md) образ собирает CI и публикует в ghcr.io. Чарт упаковываем и пушим в OCI-реестр так же, как в 9.3, но версией 0.5.0:

```bash
cd ~/notes
export GITHUB_USER="<твой-логин>"
docker build -t "ghcr.io/${GITHUB_USER}/notes:0.7.1" .
# проверка до выкатки: библиотеки метрик и трассировки из уроков 8.2 и 8.8 должны быть в образе
docker run --rm --entrypoint python "ghcr.io/${GITHUB_USER}/notes:0.7.1" -c "import prometheus_client, opentelemetry; print('ok')"
kind load docker-image "ghcr.io/${GITHUB_USER}/notes:0.7.1" --name notes
# в 9.3 ты вышел из реестра: входим снова тем же classic PAT с write:packages
read -rs GHCR_TOKEN && export GHCR_TOKEN
echo "$GHCR_TOKEN" | helm registry login ghcr.io -u "$GITHUB_USER" --password-stdin
helm package helm/notes --destination /tmp
helm push /tmp/notes-0.5.0.tgz "oci://ghcr.io/${GITHUB_USER}/charts"
```

Дальше правим репозиторий `~/notes-gitops`, файл `apps/notes/release.yaml`: версия чарта 0.5.0, `rollout.enabled: true`, `image.tag: "0.7.0"` пока прежний. Веса `HTTPRoute` и селекторы `Service` меняют плагин и Argo Rollouts, а `driftDetection` у `HelmRelease` откатил бы их назад. Поэтому в `driftDetection` добавь исключения. Целиком `HelmRelease` теперь такой:

```yaml
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: {name: notes, namespace: notes}
spec:
  interval: 1m
  timeout: 2m
  chart:
    spec: {chart: notes, version: "0.5.0", sourceRef: {kind: HelmRepository, name: notes}}
  install: {remediation: {retries: 3}}
  upgrade: {remediation: {retries: 3}}
  driftDetection:
    mode: enabled
    ignore:
      - paths: ["/spec/rules/0/backendRefs/0/weight", "/spec/rules/0/backendRefs/1/weight"]
        target: {kind: HTTPRoute}
      - paths: ["/spec/selector"]
        target: {kind: Service}
  values:
    replicaCount: 3
    image: {repository: "ghcr.io/<github-user>/notes", tag: "0.7.0"}
    externalSecret: {enabled: true}
    rollout: {enabled: true}
    # без ServiceMonitor Prometheus не увидит метрики «Заметок», и анализу нечего считать
    metrics: {enabled: true, serviceMonitor: {enabled: true}}
```

```bash
cd ~/notes-gitops
git add -A && git commit -m "notes: чарт 0.5.0, Rollout" && git push
flux reconcile kustomization apps --with-source
```

2. Запусти фоновую нагрузку. Canary получает лишь долю запросов, без потока метрикам не на чем считаться. Разбор: `while true; do ...; done` бесконечный цикл; `curl -s -o /dev/null URL` запрос без вывода и без тела ответа (`--cacert` даёт корневой сертификат из 9.4, `--resolve` направляет имя `notes.lab` на локальный адрес без правки `/etc/hosts`); `sleep 0.1` пауза 0.1 секунды, отсюда около 10 запросов в секунду; `&` в конце запускает цикл в фоне; `$!` номер фонового процесса, его сохраняем в файл, чтобы потом остановить.

```bash
# Учебная нагрузка: около 10 запросов в секунду (корень и адрес как в уроке 9.4)
while true; do curl -s -o /dev/null --cacert /tmp/notes-ca.crt --resolve notes.lab:443:127.0.0.1 https://notes.lab/notes; sleep 0.1; done &
echo $! > /tmp/load.pid
```

3. Хороший релиз: в `~/notes-gitops/apps/notes/release.yaml` поставь `image.tag: "0.7.1"`, `FAIL_RATE` не задан (по умолчанию 0). Коммит, push, наблюдение:

```bash
cd ~/notes-gitops && git commit -am "notes: 0.7.1" && git push
flux reconcile kustomization apps --with-source
kubectl argo rollouts get rollout notes -n notes -w
```

4. Плохой релиз: в `values` того же файла добавь `config: {FAIL_RATE: "0.3"}` (образ остаётся 0.7.1), коммит, push. Следи за тем же выводом и за `AnalysisRun`:

```bash
kubectl -n notes get analysisrun
kubectl -n notes describe analysisrun -l rollouts-pod-template-hash | tail -20
```

5. Останови нагрузку: `kill $(cat /tmp/load.pid); rm /tmp/load.pid`.

**Что должно получиться:** для хорошего релиза:

```text
Name:            notes
Status:          ✔ Healthy
Strategy:        Canary
  Step:          7/7
  SetWeight:     100
  ActualWeight:  100
```

Для плохого:

```text
Status:          ✖ Degraded
Message:         RolloutAborted: Rollout aborted update to revision 3: Metric "error-ratio" assessed Failed due to failed (2) > failureLimit (1)
Strategy:        Canary
  Step:          0/7
  SetWeight:     0
  ActualWeight:  0
```

Проверь, что трафик вернулся на stable: `kubectl -n notes get httproute notes -o jsonpath='{.spec.rules[0].backendRefs[*].weight}'` печатает `100 0`.

**Как читать вывод:** `Status` итог: `Healthy` всё хорошо, `Degraded` релиз прерван. `Step: 7/7` дошли до последнего шага, `0/7` откатились в начало. `SetWeight` вес, который контроллер просил, `ActualWeight` вес, который реально применён (они могут временно отличаться, пока поды стартуют). В сообщении об abort видно, какая метрика провалилась и почему: `failed (2) > failureLimit (1)` значит, две неудачных проверки при допустимой одной. Полный вывод команды содержит ещё таблицу ReplicaSet и AnalysisRun, здесь показано главное; номер ревизии у тебя будет свой. `jsonpath` в последней команде достаёт из объекта только нужные поля: `100 0` это веса stable и canary.

**Объясни себе:**
- Где именно принято решение об откате: в Kubernetes, Prometheus или контроллере Rollouts?
- Что бы случилось без нагрузки? Какой статус получил бы `AnalysisRun`?
- Что в git после автоматического отката: какая версия там записана, и чем это опасно для GitOps?

**Типичные ошибки:**
- `Metric "error-ratio" assessed Inconclusive due to inconclusive (1) > inconclusiveLimit (0)`: запрос вернул пустой результат (нет запросов к canary или метрика не доехала). Запусти нагрузку, проверь запрос в Prometheus.
- `HTTPRoute "notes" ... is forbidden` в событиях: не выдан RBAC из задания 1.
- Rollout завис на `Paused` без таймера: шаг `pause: {}` без `duration` ждёт ручной команды. Продолжи: `kubectl argo rollouts promote notes -n notes`.

> Попроси нейросеть объяснить вывод `kubectl argo rollouts get rollout notes` и вывод `describe analysisrun`: какой шаг идёт и почему релиз стоит. Проверь по таблице статусов из теории: нейросеть может принять `Inconclusive` за провал.
{: .ai}

### Задание 4. Шаг проекта: релиз 0.7.1 в «Заметках»

**Цель:** состояние проекта совпадает с контрактом: app v7.1, образ 0.7.1, тег git `v0.7.1`, чарт 0.5.0.

**Предскажи:** Flux увидел новый коммит, а `Rollout` откатился по анализу. Flux видит расхождение между git и кластером или нет?

<details markdown="1">
<summary>Ответ</summary>

Нет. Откат Rollouts не меняет манифест `Rollout`: в git и кластере записан один и тот же шаблон пода (новый), просто контроллер держит canary в состоянии abort и весь трафик на stable. Поэтому Flux ничего не «чинит», а исправлять надо коммитом в git.

</details>

**Шаги:**

1. Убери плохой `FAIL_RATE` из values (пусть по умолчанию 0) и оставь `rollout.enabled: true`.
2. Проверь, что версия и файлы на месте, обнови зеркало `notes-gitops` в основном репозитории и выпусти релиз. `rsync` копирует каталог (как в 9.3), `git tag v0.7.1` ставит метку на текущий коммит, `git push origin main v0.7.1` отправляет и ветку, и метку:

```bash
rsync -a --exclude .git ~/notes-gitops/ ~/notes/gitops/
cd ~/notes
git add app.py helm/notes gitops
git commit -m "Canary-релиз через Argo Rollouts, FAIL_RATE, образ 0.7.1"
git tag v0.7.1
git push origin main v0.7.1
```

3. Убедись, что Flux применил и Rollout здоров:

```bash
flux get helmreleases -n notes
kubectl argo rollouts get rollout notes -n notes | head -4
```

**Что должно получиться:**

```text
NAME   REVISION  SUSPENDED  READY  MESSAGE
notes  0.5.0     False      True   Helm upgrade succeeded for release notes/notes.v5 with chart notes@0.5.0
```

```text
Name:            notes
Namespace:       notes
Status:          ✔ Healthy
Strategy:        Canary
```

**Как читать вывод:** в первой таблице `READY True` и `Helm upgrade succeeded` значит, что Flux применил чарт 0.5.0; `notes.v5` в тексте это номер ревизии Helm (у тебя будет свой). Во второй `Healthy` и `Strategy: Canary` подтверждают, что Rollout здоров и работает по canary.

**Объясни себе:**
- Почему тег образа и тег git совпадают (`0.7.1` и `v0.7.1`)?
- Что нужно добавить в процесс, чтобы плохой релиз не мог получить тот же тег ещё раз?

**Типичные ошибки:**
- `error: src refspec main does not match any`: ветка в репозитории называется иначе; проверь `git branch --show-current`.
- `Helm upgrade failed: ... rollouts.argoproj.io "notes" is invalid`: несовместимая правка `steps` в values; проверь `helm template`.

## Сломай и почини

Скрипта поломки для этого урока нет: ломаешь руками через git. Выбери сценарий:

1. **Inconclusive.** В `helm/notes/templates/analysistemplate.yaml` замени `namespace="notes"` в запросе на `namespace="notes2"`. Шаблон едет в кластер только с чартом, поэтому подними `version` до 0.5.1, выполни `helm package` и `helm push` как в задании 3, впиши 0.5.1 в `apps/notes/release.yaml`, закоммить, запушь, запусти нагрузку и выкати новую версию.
2. **Вес не меняется.** Удали `ClusterRoleBinding argo-rollouts-gatewayapi` (`kubectl delete clusterrolebinding argo-rollouts-gatewayapi`), перезапусти контроллер и выкати новую версию.
3. **Автоматический откат.** Выкати версию с `config.FAIL_RATE: "0.3"` (это штатное задание 3, теперь разбери его по вопросам ниже).
4. **Ошибки БД после отката.** Подготовь миграцию, которая переименовывает колонку без сохранения старой, и откати релиз. Схему у нас ведёт приложение, поэтому этот сценарий разбирается на бумаге: опиши, что увидят пользователи.

Чини через git. Ручной `kubectl edit` Flux откатит. Исключение сценарий 2: права и плагин из задания 1 применены через `kubectl`, их и возвращай через `kubectl`.

### Симптом

Одно из четырёх: (1) релиз завис, `AnalysisRun` в состоянии `Inconclusive`; (2) canary-поды получают трафик не по весу, вес в `HTTPRoute` не меняется; (3) плохая версия откатилась сама и это надо объяснить; (4) после отката приложение возвращает ошибки БД.

### Гипотезы

- Запрос анализа не возвращает данных (метка, окно, нет нагрузки).
- Плагин не загружен или у контроллера нет прав на `HTTPRoute`.
- Порог анализа сработал верно: canary действительно отдаёт 500.
- Схема БД изменилась несовместимо с предыдущей версией кода.

### Проверки

```bash
kubectl -n notes describe analysisrun | tail -30
kubectl -n argo-rollouts logs deploy/argo-rollouts | tail -30
kubectl -n notes get httproute notes -o yaml | grep -A8 backendRefs
kubectl -n notes logs -l app.kubernetes.io/name=notes --tail=20
```

`describe analysisrun` показывает результат каждой проверки и сообщение об ошибке; логи контроллера показывают проблемы с плагином и правами; `grep -A8 backendRefs` печатает 8 строк после совпадения, там видны текущие веса.

### Исправление

<details markdown="1">
<summary>Разбор всех сценариев</summary>

1. `Inconclusive`. Смотри `Message` в `AnalysisRun`: пустой результат запроса. Скопируй запрос в Prometheus (port-forward на 9090). Причины: опечатка в метке (`namespace`, `pod`), окно `rate` короче двух интервалов сбора, нет нагрузки на canary. Исправь запрос или запусти нагрузку. Rollout после `Inconclusive` стоит на паузе. Исправь причину (правку шаблона опубликуй следующей версией чарта, 0.5.2, и впиши её в `release.yaml`), дождись применения Flux, затем `kubectl argo rollouts abort notes -n notes` и `kubectl argo rollouts retry rollout notes -n notes`: релиз пойдёт заново с новым `AnalysisRun`. Если решено идти дальше без анализа, `kubectl argo rollouts promote notes -n notes`.
2. Вес не меняется. Смотри логи контроллера, там одна из двух причин.
   - `forbidden`: нет ClusterRoleBinding. Эти объекты мы применили через `kubectl`, не через git, поэтому Flux их не вернёт. Выполни ещё раз блок с `ClusterRole` и `ClusterRoleBinding` из задания 1 (`kubectl apply -f - <<'YAML' ...`), потом `kubectl -n argo-rollouts rollout restart deploy/argo-rollouts`.
   - `plugin ... not found` или ошибка загрузки: проверь ConfigMap `argo-rollouts-config` (имя плагина и URL) и перезапусти контроллер. Пока плагин не загружен, Rollout меняет только число подов, и 10% трафика превращаются в долю подов.
3. Автоматический abort. Это штатная работа: `FAIL_RATE=0.3` даёт около 30% ошибок на canary, порог 5%. Убери причину, выкати новую ревизию.
4. Схема БД. Релиз удалил или переименовал колонку. Откат кода не вернёт схему. Верни колонку миграцией вперёд (roll-forward), а в будущем делай expand/contract.

</details>

## ИИ в помощь

Нейросеть неплохо читает статусы `AnalysisRun` и пишет запросы PromQL, но путает версии API Argo Rollouts и забывает про пустой ответ. Общие правила: [ИИ-помощник](../../load-tester/ai.md). Настоящие значения секретов в запрос не вставляй: заменяй их на `CHANGE_ME`.

**Задача:** разобрать, почему релиз завис.

```text
Релиз Argo Rollouts стоит, вот вывод `kubectl argo rollouts get rollout notes` и `kubectl describe analysisrun`:
<вставь вывод>.
Объясни, в каком состоянии релиз, это `Failed`, `Inconclusive` или обычная пауза, и назови три проверки по порядку.
```
{: .wrap}

**Проверь ответ:** сверь с таблицей статусов из теории. Типичная ошибка: нейросеть советует `abort` или менять порог, когда на самом деле запрос вернул пустой результат или стоит `pause: {}`.

**Задача:** составить запрос для анализа canary.

```text
Напиши запрос PromQL для AnalysisTemplate Argo Rollouts: доля ответов 5xx по метрике `notes_http_requests_total` только у подов canary, окно 2 минуты, условие успеха `result[0] < 0.05`. Объясни каждую часть.
```
{: .wrap}

**Проверь ответ:** в запросе должен быть фильтр по `pod` с хешем canary, а условия должны содержать проверку `len(result) > 0`. Типичная ошибка: общая доля ошибок сервиса без фильтра по подам, из-за чего плохая версия проходит.

**Задача:** спланировать миграцию БД под автоматический откат.

```text
Нужно переименовать колонку `text` в `body` в таблице `notes`, а релиз идёт через canary с автоматическим откатом. Разбей миграцию на релизы по expand/contract и для каждого релиза скажи, безопасен ли откат на предыдущий.
```
{: .wrap}

**Проверь ответ:** должно быть три релиза (добавить, перейти, удалить), а откат безопасен, пока старая колонка существует. Типичная ошибка: один релиз с `RENAME COLUMN` и фраза «откат всё вернёт».

## Словарик урока

| Термин | Простыми словами |
|---|---|
| Canary (канареечный релиз) | Новая версия получает малую долю трафика и расширяется по шагам, пока метрики в норме |
| Blue/green | Две полные копии; трафик переключается с «синей» на «зелёную» одним действием |
| Rolling update | Поды заменяются по одному, решение только по пробам |
| Shadow | Копия трафика идёт на новую версию, ответы выбрасываются |
| Feature flag | Переключатель функции: код в проде, но функция включается отдельно |
| Argo Rollouts | Контроллер, заменяющий Deployment и двигающий трафик по шагам |
| `Rollout` | Ресурс вместо Deployment, с блоком `canary` |
| `AnalysisTemplate` / `AnalysisRun` | Описание проверки метрики и её конкретный запуск с результатом |
| `Successful` / `Failed` / `Inconclusive` | Проверка прошла / провалилась (релиз прерывается) / нет данных (ждёт человека) |
| Stable / canary | Проверенная и новая версия |
| Вес (`weight`) | Число в `backendRefs`; доля трафика равна весу, делённому на сумму весов |
| `pod-template-hash` | Хеш шаблона пода, по нему отличают поды разных версий |
| Abort | Прерывание релиза с возвратом трафика на stable |
| Expand/contract | Миграция БД в несколько релизов: добавить, перейти, удалить |
| Синтетический трафик | Искусственные запросы для проверки, когда настоящих мало |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

Кластер Kubernetes не запускался, `docker`, `kind` и `helm` для проверки этого текста не использовались. Шаблоны чарта не прогонялись (`helm lint` и `helm template` не выполнялись, синтаксис проверен чтением). Код `FAIL_RATE` сверен с эталоном `project/notes/versions/v7.1.py`. Вывод команд показан как образец формата, у тебя имена, время и номера ревизий будут другими.

- Argo Rollouts: v1.10.0
- Плагин Gateway API для Argo Rollouts: v0.17.0
- Envoy Gateway: v1.9.2
- kube-prometheus-stack: chart 91.8.2
- Flux: v2.9.5
- Helm-чарт `notes`: 0.5.0, appVersion 0.7.1
- app.py: v7.1, образ `notes:0.7.1`

## Итог урока: ты умеешь

- [ ] умею объяснить разницу между rolling, blue/green, canary и shadow
- [ ] умею установить Argo Rollouts и подключить плагин Gateway API
- [ ] умею описать `Rollout` с шагами 10/30/60/100 и двумя Service
- [ ] умею написать `AnalysisTemplate` с запросом только по подам canary
- [ ] умею отличить `Failed` от `Inconclusive` и починить пустой запрос
- [ ] умею показать автоматический откат плохой версии и объяснить, где он произошёл
- [ ] умею объяснить, почему откат кода не откатывает схему БД и что такое expand/contract

**Дальше:** [Урок 9.7: Платформа целиком: разбор и слабые места](07-platform-review.md)
