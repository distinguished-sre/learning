---
layout: lesson
title: "cert-manager: TLS-сертификаты автоматически"
topic: 9
lesson: "9.4"
time: "3 ч"
---

## Зачем это нужно

**Сертификат** (certificate) это цифровой «паспорт» сервера: файл, в котором написано, для какого имени (например `notes.lab`) он выдан, до какого числа действует и кто за него поручился. Без него браузер не включит замочек HTTPS и скажет «небезопасно». Подробно было в [уроке 2.6](../02-network/06-tls.md).

У паспорта есть срок. Сертификат, выпущенный руками, однажды истекает, обычно в пятницу вечером, и никто не помнит, как его выпускали. Это одна из самых частых «глупых» аварий в проде. Вот что видит пользователь:

```text
Ваше подключение не защищено
NET::ERR_CERT_DATE_INVALID
```

Сроки при этом сокращаются. По решению CA/Browser Forum (там браузеры и центры сертификации договариваются о правилах) публичный сертификат с марта 2026 года живёт не больше 200 дней, затем будет 100, а потом 47. Менять их руками на десятке сервисов никто не станет, нужна автоматика. Свой CA на стенде эти правила не ограничивают, но привыкать к коротким срокам стоит и там.

Идея урока: описать в git, какой сертификат нужен, а выпуск, хранение и продление поручить программе внутри кластера Kubernetes ([урок 5.1](../05-kubernetes/01-why-k8s-cluster.md)). Она называется **cert-manager**: как секретарь, который помнит сроки твоих документов и сам подаёт на продление. Поставим мы его через Flux ([урок 9.3](03-gitops-flux.md)), который сам применяет описание из git.

Шаг проекта: Secret `notes-tls`, который в [уроке 5.4](../05-kubernetes/04-ingress-gateway.md) создавался командой, заменяется ресурсом `Certificate`. Подписывает его локальный центр сертификации (CA, certificate authority: тот, кто подписывает сертификаты и кому доверяют). cert-manager и выпускающие ресурсы лежат в `notes-gitops`.

## Что нужно знать

- [Урок 2.6: TLS и HTTPS](../02-network/06-tls.md): цепочка доверия (сертификат подписан CA, тот подписан корневым, которому доверяет клиент), SAN (список имён, для которых выдан сертификат), срок действия, `openssl x509` (команда, которая печатает содержимое сертификата).
- [Урок 5.4: Ingress и Gateway API](../05-kubernetes/04-ingress-gateway.md): Gateway `notes-gw` (входная «дверь» кластера, которая принимает запросы снаружи), listener 443 (её порт для HTTPS) и Secret `notes-tls` (то, откуда она берёт сертификат).
- [Урок 5.6: ConfigMap и Secret](../05-kubernetes/06-config-secrets.md): что такое Secret в Kubernetes.
- [Урок 5.9: Helm](../05-kubernetes/09-helm.md): чарты, values, версии чартов.
- [Урок 9.3: GitOps и Flux](03-gitops-flux.md): `HelmRelease`, `Kustomization`, `dependsOn`, репозиторий `notes-gitops`.

## Картина целиком

Представь паспортный стол. Ты говоришь: «нужен паспорт на такое-то имя», стол изготавливает документ, ставит печать и выдаёт, а до конца срока сам напоминает: «пора менять». Заявка это **Certificate**, печать и того, кто её ставит, описывает **издатель** (Issuer), готовый паспорт это **Secret**, а сотрудник, который всё делает, cert-manager. Паспорту верят, потому что доверяют столу. Готовый паспорт cert-manager кладёт в хранилище кластера, и оттуда его забирает Gateway.

```mermaid
flowchart LR
    C["Certificate notes-tls<br>issuerRef: notes-ca<br>(ты, в git)"] --> CM
    subgraph CM["cert-manager в кластере"]
        K["1. делает закрытый ключ"] --> R["2. создаёт CertificateRequest"]
        R --> I["3. ClusterIssuer notes-ca<br>подписывает"]
        I --> W["4. кладёт tls.crt, tls.key<br>в Secret notes-tls"]
        W --> RE["потом: за 30 дней до конца<br>повторяет 1-4"]
    end
    W --> GW["Gateway notes-gw, listener 443<br>читает Secret notes-tls"]
```

## Теория

### Зачем сертификаты и что в них лежит

Когда ты открываешь `https://notes.lab`, браузер должен убедиться, что на другом конце именно этот сервер, а не подделка. Пароль не подходит: его пришлось бы заранее раздать всем клиентам. Поэтому сервер предъявляет сертификат, а клиент проверяет подпись.

Сертификат это файл (`tls.crt`) с полями: для каких имён он выдан (SAN, Subject Alternative Name, список доменов вроде `notes.lab`), кто выдал (issuer), срок действия (`notBefore`, `notAfter`) и открытый ключ сервера. К нему есть закрытый ключ (`tls.key`): им сервер доказывает, что сертификат его. Этот ключ никому не отдают.

Причина красной страницы лежит в этих полях. Команда показывает сертификат сервера: `s_client` подключается как браузер, а `x509` печатает только издателя, даты и список имён:

```bash
echo | openssl s_client -connect notes.lab:443 -servername notes.lab 2>/dev/null | openssl x509 -noout -issuer -dates -ext subjectAltName
```

Ожидаемый вывод:

```text
issuer=CN = notes-lab-ca
notBefore=Sep 30 10:00:00 2026 GMT
notAfter=Dec 29 10:00:00 2026 GMT
X509v3 Subject Alternative Name: critical
    DNS:notes.lab
```

`issuer` кто подписал, `DNS:notes.lab` для какого имени выдан. Между `notBefore` и `notAfter` здесь 90 дней: столько живёт сертификат.

Частая ошибка: думают, что сертификат шифрует трафик. Нет. Трафик шифруется сеансовым ключом, о котором клиент и сервер договариваются при установке соединения (рукопожатии, handshake; в TLS 1.3 это обмен ключами ECDHE). Закрытый ключ сервера только доказывает, что на том конце владелец сертификата, а сам сертификат связывает имя с открытым ключом и подтверждает это подписью издателя.

> **Главное:** сертификат связывает имя с открытым ключом и подтверждён подписью, закрытый ключ остаётся у сервера, а трафик шифрует сеансовый ключ из рукопожатия.
{: .key}

Теперь о том, откуда сертификаты берутся в кластере.

### Оператор и CRD: как cert-manager вообще работает

В Kubernetes нет понятия «сертификат», есть только Secret, хранилище байтов. Новому слову кластер учат так же, как в [уроке 9.2](02-vault-k8s-eso.md): CRD добавляет `kind: Certificate`, а контроллер cert-manager в цикле сверяет написанное с фактом и исправляет разницу. У cert-manager такие CRD:

| Ресурс | Что это | Кто создаёт |
|---|---|---|
| `Issuer` / `ClusterIssuer` | Кто выпускает сертификаты. `Issuer` живёт в одном namespace, `ClusterIssuer` на весь кластер | ты |
| `Certificate` | Что тебе нужно: имена, срок, в какой Secret положить результат | ты |
| `CertificateRequest` | Один запрос на подпись к издателю | cert-manager |
| `Order` и `Challenge` | Только для ACME (Let's Encrypt, о нём ниже): заказ и проверка владения доменом | cert-manager |

Работу делает под `cert-manager`, два вспомогательных трогать не придётся.

**Разобранный пример (что происходит после `kubectl apply` Certificate).** Шаги совпадают с номерами на схеме выше.

1. Контроллер видит `Certificate` без готового Secret и генерирует закрытый ключ.
2. Создаёт `CertificateRequest`: «подпиши этот открытый ключ для имени `notes.lab`».
3. Издатель подписывает и возвращает сертификат.
4. Контроллер записывает `tls.crt`, `tls.key`, `ca.crt` в Secret и ставит `Certificate` статус `Ready=True`.

За `renewBefore` до конца срока шаги 1-4 повторяются, и Secret обновляется на месте.

Частая ошибка: думают, что `Certificate` и Secret это одно и то же.

> **Главное:** `Certificate` это желание, Secret это результат, а делает работу контроллер cert-manager.
{: .key}

В git хранят только `Certificate`: Secret с ключом туда не кладут и руками не правят.

### Issuer и ClusterIssuer: кто ставит печать

Сертификат ценен только подписью того, кому доверяют. Значит, нужно сказать cert-manager: «подписывай вот этим».

`Issuer` описывает подписанта внутри одного namespace, `ClusterIssuer` во всём кластере. Тип подписанта задаёт блок в `spec`. Сейчас нужны два: `selfSigned` (сертификат подписывает сам себя) и `ca` (подписывает ключом из Secret). Есть и другие, например `acme` для Let's Encrypt и `vault`. Ключ издателя `ca` cert-manager для `ClusterIssuer` ищет в своём namespace (`cert-manager`), а для `Issuer` в namespace самого издателя. Отсюда выбор: общий на всех это `ClusterIssuer`, свой у команды это `Issuer`.

Частая ошибка: думают, что от `ClusterIssuer` сертификат общий на весь кластер. Нет: сертификат выпускается для конкретного `Certificate` и кладётся в его namespace. «Кластерный» только издатель.

> **Главное:** издатель описывает, чем подписывать, и `ClusterIssuer` кластерный только сам по себе, а не его сертификаты.
{: .key}

Для стенда построим свой издатель из трёх ресурсов.

### Локальный CA: цепочка для стенда

Let's Encrypt не выдаст сертификат на `notes.lab`: такого домена нет в публичном DNS, проверить владение нельзя. Поэтому строим свой центр сертификации прямо на cert-manager. Цепочка из трёх ресурсов, каждый опирается на предыдущий:

```mermaid
flowchart LR
    SS["ClusterIssuer selfsigned<br>подписывает сам себя<br>(нужен один раз)"] --> CA["Certificate notes-ca<br>isCA: true, корневой<br>Secret notes-ca в cert-manager"] --> CI["ClusterIssuer notes-ca<br>подписывает ключом<br>из Secret notes-ca"] -->|"выпускает"| T["Certificate notes-tls<br>(для Gateway)"]
```

Это то же, что ты делал руками в [уроке 2.6](../02-network/06-tls.md) (свой ключ, свой CA, подпись), только каждый шаг описан ресурсом, а за сроками следит оператор.

**Следствие, которое ломает новичков.** Браузер и `curl` не доверяют нашему CA, пока ты не добавишь его корневой сертификат в доверенные. Для `curl` это флаг `--cacert файл`. Ошибка `unable to get local issuer certificate` значит: «не смог построить цепочку до известного мне корня». Имя и срок при этом ещё не проверены, после настройки доверия могут всплыть другие ошибки. В проде корень публичного или корпоративного CA уже есть на всех машинах.

Частая ошибка: думают, что раз браузер ругается, сертификат недействителен. Он может быть в полном порядке, просто клиент не знает подписанта. Читай, что именно говорит ошибка: истёк срок, не то имя или неизвестный издатель.

> **Главное:** на стенде свой центр сертификации строится из трёх ресурсов, но клиенты ему не доверяют, пока ты не скажешь.
{: .key}

> **Как в проде:** корневой CA держат офлайн (ключ вне кластера, часто на аппаратном модуле), а cert-manager (или Vault PKI, [урок 9.1](01-secrets-problem-vault.md)) получает от него только промежуточный CA и им подписывает рабочие сертификаты. Корень живёт годами (`duration: 8760h`, то есть год, на стенде только для учёбы), промежуточный меньше, листовые (конечные, для сервисов) меньше всех. Корень раздают на машины и в поды отдельным инструментом, например trust-manager, а не флагом `--cacert` на каждом клиенте.

> **Проверь понимание:** зачем нужен `selfsigned`, если рабочие сертификаты выпускает `notes-ca`?

<details markdown="1">
<summary>Ответ</summary>

`selfsigned` подписывает только один сертификат: корень `notes-ca`. Иначе негде взять первый ключ, ведь подписывать корень некому. Рабочие сертификаты дальше выпускает `notes-ca`.

</details>

Теперь про сроки.

### Срок, продление и сколько им можно верить

Короткий срок ограничивает вред от утечки ключа, но менять приходится часто, поэтому менять должен автомат.

В `Certificate` два поля времени: `duration` (срок жизни) и `renewBefore` (за сколько до конца начинать продление). По умолчанию срок 90 дней, продление за 30 дней до конца. Если оператор сломался, у тебя остаётся месяц, чтобы заметить.

Пример: `duration: 2160h` это 90 суток (2160 / 24), `renewBefore: 720h` это 30 суток. Сертификат выпущен 1 октября и истекает 30 декабря, продление начнётся около 30 ноября.

> **Прикинь сам:** `duration: 720h`, `renewBefore: 240h`. Через сколько суток после выпуска начнётся продление?
{: .predict}

720 часов это 30 суток, 240 это 10 суток. Продление начнётся за 10 суток до конца, то есть на 20-е сутки после выпуска.

Продление обновляет Secret, но не гарантирует, что приложение подхватит новый файл. Envoy Gateway следит за Secret и перечитывает его сам. Приложение, которое читает сертификат один раз при старте (старый nginx, Java-сервисы), нужно перезагружать. Поэтому `READY True` это лишь статус Secret, а проверять надо то, что сервер отдаёт по сети (`openssl s_client`).

> **cmctl** это отдельная утилита cert-manager: `cmctl status certificate notes-tls -n notes` показывает сводку по сертификату и последнему запросу, `cmctl renew notes-tls -n notes` сразу запускает перевыпуск. Установка: `brew install cmctl` или бинарник из релизов cert-manager.

> **Главное:** продление обновляет Secret, но не гарантирует, что приложение подхватит файл, поэтому проверяют то, что отдаёт сервер.
{: .key}

> **Проверь понимание:** сертификат продлён, `kubectl get certificate` показывает `READY True`, а клиенты видят истёкший. Где искать?

<details markdown="1">
<summary>Ответ</summary>

Secret обновился, но сервер отдаёт старый сертификат из памяти. Проверь `openssl s_client -connect ... | openssl x509 -noout -dates` на самом пути клиента. Затем убедись, что listener ссылается на верный Secret, и перезагрузи компонент, который не умеет перечитывать файлы.

</details>

Теперь о том, что проверяет клиент.

### Как клиент проверяет сертификат по шагам

Браузер, `curl` или другое приложение проверяет у сертификата четыре вещи:

1. **Имя.** Адрес, по которому ты пришёл, должен быть в списке SAN. Пришёл на `www.notes.lab`, а в списке только `notes.lab`: проверка не пройдена.
2. **Срок.** Сегодня должно быть между `notBefore` и `notAfter`.
3. **Подпись.** Клиент открытым ключом издателя проверяет, что сертификат подписан его закрытым ключом ([урок 2.6](../02-network/06-tls.md)). Без этого ключа подпись не подделать.
4. **Доверие к издателю.** Издатель должен быть в списке, которому доверяет сам клиент (trust store, хранилище доверенных корневых сертификатов в системе или браузере). Или сам издатель подписан кем-то из этого списка: так строится цепочка.

```mermaid
flowchart LR
    SRV["Сервер notes.lab присылает<br>сертификат notes.lab,<br>подписан notes-lab-ca"] --> CH["Клиент проверяет"]
    CH --> P1["1. имя notes.lab есть в SAN?"]
    CH --> P2["2. сегодня между notBefore и notAfter?"]
    CH --> P3["3. подпись notes-lab-ca настоящая?"]
    CH --> P4["4. notes-lab-ca в хранилище доверенных корней?"]
```

Страница красная, если хотя бы на один вопрос ответ «нет».

На стенде `curl https://notes.lab` ответит `unable to get local issuer certificate`: упала проверка 4, потому что `notes-lab-ca` создан cert-manager и твоя система о нём не знает. Сертификат править не нужно, нужно сказать клиенту, кому верить: `curl --cacert ca.crt https://notes.lab`.

> **Прикинь сам:** сертификат выпущен на `notes.lab`, срок в порядке, издателя в хранилище клиента нет. Какая из четырёх проверок упадёт?
{: .predict}

Четвёртая, доверие к издателю. Имя и срок в порядке, а клиент не знает подписавшего. Лечится передачей корневого сертификата клиенту.

Текст ошибки в браузере говорит, какая проверка упала: `NET::ERR_CERT_DATE_INVALID` это срок, `ERR_CERT_COMMON_NAME_INVALID` это имя, `ERR_CERT_AUTHORITY_INVALID` это доверие к издателю. Читай текст, а не цвет.

> **Главное:** клиент делает четыре проверки: имя, срок, подпись и доверие, а текст ошибки показывает, какая упала.
{: .key}

Куда ложится результат выпуска, дальше.

### Secret типа kubernetes.io/tls: куда cert-manager кладёт результат

Gateway не умеет «просить сертификат у cert-manager». Ему нужно простое общее место, откуда читать, и это Secret ([урок 5.6](../05-kubernetes/06-config-secrets.md)).

Для TLS используется Secret типа `kubernetes.io/tls`: Kubernetes проверяет, что в нём есть `tls.crt` (сертификат, возможно вместе с цепочкой) и `tls.key` (закрытый ключ). cert-manager добавляет `ca.crt` (сертификат издателя, нужен клиентам для проверки подписи), но только если издатель отдаёт CA, как наш локальный. У ACME (Let's Encrypt) `ca.crt` нет. Имя Secret ты задаёшь в `Certificate.spec.secretName`, а Gateway указывает то же имя в поле `certificateRefs` у listener 443. Имена должны совпасть буква в букву.

```mermaid
flowchart LR
    C["Certificate notes-tls<br>secretName: notes-tls<br>dnsNames: notes.lab"] -->|"создаёт и обновляет"| SEC["Secret notes-tls<br>тип kubernetes.io/tls<br>tls.crt, tls.key, ca.crt"]
    GW["Gateway notes-gw<br>listener https<br>certificateRefs: notes-tls"] -->|"читает"| SEC
```

Посмотреть, что внутри (похожие команды будут в практике): `kubectl -n notes get secret notes-tls -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -noout -issuer -dates`. Первая часть достаёт сертификат в base64 (это не шифрование, а способ записать байты буквами), `base64 -d` декодирует, `openssl x509` печатает поля.

Частая ошибка: думают, что ключ защищён, раз лежит в Secret. Secret по умолчанию только закодирован, и любой с правом читать Secret в этом namespace получит закрытый ключ. Поэтому такие права выдают так же осторожно, как пароли ([урок 5.12](../05-kubernetes/12-k8s-security.md)).

> **Главное:** имя Secret в `Certificate` и в Gateway должно совпасть, а ключ в нём только закодирован, но не зашифрован.
{: .key}

Если сертификат не выпускается, причину ищут по цепочке объектов.

### Как искать причину: цепочка объектов от Certificate до Challenge

Когда `Certificate` остаётся `Ready=False`, сообщение на нём обычно короткое («Issuing certificate as Secret does not exist»). Причина лежит глубже. Объекты порождают друг друга сверху вниз, и статус каждого говорит о своём шаге:

```mermaid
flowchart TD
    C["Certificate: хочу сертификат<br>kubectl describe certificate X"] --> CR["CertificateRequest: подпиши этот ключ<br>kubectl describe certificaterequest"]
    CR --> O["Order (только ACME): заказ у Let's Encrypt<br>kubectl describe order"]
    O --> CH["Challenge (только ACME): докажи, что домен твой<br>kubectl describe challenge"]
```

В локальном CA лестница короче: только `Certificate` и `CertificateRequest`. Спускайся, пока не найдёшь первый объект с ошибкой в `Events` (последние события в конце вывода `kubectl describe`) или в `status.conditions`.

Пример: `Certificate notes-tls` в `Ready False`, `CertificateRequest` есть, `APPROVED True`, `READY False`. Его `describe` показывает `Referenced "ClusterIssuer" not found: clusterissuer.cert-manager.io "notes-cs" not found`: опечатка в `issuerRef.name`, `notes-cs` вместо `notes-ca`.

Частая ошибка: не готов `Certificate`, значит удалить и создать заново. Иногда помогает, но причина остаётся и вернётся. Сначала `describe` по лестнице.

> **Главное:** причину ищут по лестнице объектов сверху вниз до первой ошибки в `Events`.
{: .key}

> **Проверь понимание:** где сначала ищешь причину, если `Certificate` `Ready False` и `CertificateRequest` не существует совсем?

<details markdown="1">
<summary>Ответ</summary>

В самом `Certificate` (`describe`, раздел Events) и в логах пода `cert-manager`. Если запроса нет, значит контроллер даже не дошёл до подписи: частая причина в ошибке самой спецификации или в том, что контроллер не работает (проверь `kubectl -n cert-manager get pods`).

</details>

Теперь о том, что происходит при продлении.

### Что произойдёт при продлении: ключ, Secret и перезапуск

В момент `renewBefore` cert-manager повторяет цикл: новый `CertificateRequest` (с новым или прежним закрытым ключом, это задаёт `privateKey.rotationPolicy`), новый сертификат, и он **перезаписывает** `tls.crt` (и `tls.key`, если ключ менялся) в том же Secret. Имя и namespace прежние, поэтому ссылки потребителей не ломаются. Дальше всё зависит от потребителя:

- Envoy Gateway следит за Secret и подхватывает новое без перезапуска.
- Приложение, которое читает файл один раз при старте, отдаёт старый, пока его не перезапустят.
- Если Secret смонтирован в под как файл, файл обновится примерно за минуту, но приложение должно его перечитать. Надёжнее перезапустить под.

Пример: старый сертификат истекает 30 декабря, 30 ноября cert-manager выпускает новый. У Envoy он уже свежий, а старый nginx за тем же Secret отдаёт прежний. 30 декабря клиенты увидят ошибку, хотя `kubectl get certificate` с ноября показывает `Ready True`.

Продление не вызывает деплой: Secret поменялся, а под не пересоздаётся. Если приложение не умеет перечитывать, перезапуск организуют отдельно (есть инструменты, которые следят за Secret и перекатывают поды).

> **Главное:** продление перезаписывает Secret на месте, а перезапуск потребителей, которые читают файл раз, нужно организовать отдельно.
{: .key}

Теперь о самой заявке.

### Поля Certificate: какие имена и для чего выпускать

`Certificate` это заявка, и половина случаев «сертификат не работает» это неверно заполненные имена.

Главные поля `spec`:

- **`dnsNames`**: список имён (SAN), для которых годится сертификат. Сюда идут все адреса, по которым ходят к сервису.
- **`commonName`**: старое поле «главное имя». Современные клиенты смотрят только в SAN, поэтому имя обязательно пишут в `dnsNames`.
- **`secretName`**: куда положить результат (разобрано выше).
- **`issuerRef`**: кто подписывает: `name` и `kind` (`Issuer` или `ClusterIssuer`). Если перепутать `kind`, cert-manager будет искать издателя не там.
- **`duration` и `renewBefore`**: срок жизни и момент продления.
- **`isCA`**: сертификат сам может подписывать другие (нужно корню и промежуточным CA).

```yaml
spec:
  secretName: notes-tls        # Secret, который прочитает Gateway
  dnsNames:
    - notes.lab                # все имена, по которым ходят клиенты
  issuerRef:
    name: notes-ca             # имя издателя
    kind: ClusterIssuer        # именно ClusterIssuer, а не Issuer
```

Читается так: «выпусти сертификат для `notes.lab`, подпиши кластерным издателем `notes-ca`, положи в Secret `notes-tls`». Добавишь в `dnsNames` новое имя, и cert-manager сам перевыпустит сертификат.

> **Прикинь сам:** в `dnsNames` только `notes.lab`. Что увидит клиент на `https://api.notes.lab`?
{: .predict}

Ошибку имени: `api.notes.lab` нет в SAN. Достаточно дописать его в `dnsNames`.

> **Главное:** сертификат работает только для имён из `dnsNames`, и `commonName` современные клиенты не читают.
{: .key}

Для публичного домена понадобится ACME.

### ACME и Let's Encrypt для реального домена

Публичному сертификату должны доверять все браузеры, значит, издатель обязан убедиться, что домен твой. Для этого есть протокол ACME (Automatic Certificate Management Environment): Let's Encrypt просит доказать владение доменом, а cert-manager сам проходит проверку и создаёт для этого `Order` (заказ) и `Challenge` (испытание). Два основных способа:

- **HTTP-01**: издатель заходит по `http://<домен>/.well-known/acme-challenge/<токен>`, cert-manager временно отдаёт этот токен. Нужен открытый порт 80 из интернета. Wildcard-сертификаты (`*.example.com`) так не выдаются.
- **DNS-01**: cert-manager создаёт TXT-запись `_acme-challenge.<домен>` через API твоего DNS-провайдера. Порт 80 не нужен, подходит для wildcard и закрытых сервисов, но нужны права на DNS.

Издатель для боевого домена выглядит так. В лаборатории мы его не применяем: `notes.lab` недоступен снаружи. Пример пригодится в облаке ([тема 6](../06-cloud/index.md)) на домене `notes.<твой-домен>`:

```yaml
# Только для реального домена. В kind не применяем.
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: CHANGE_ME@example.com          # контакт аккаунта ACME; писем об истечении Let's Encrypt не шлёт, страховка это мониторинг сроков
    privateKeySecretRef:
      name: letsencrypt-account-key       # ключ аккаунта ACME
    solvers:
      - http01:
          gatewayHTTPRoute:
            parentRefs:
              - name: notes-gw
                namespace: notes
                kind: Gateway
```

Солвер `gatewayHTTPRoute` работает, только если в cert-manager включена поддержка Gateway API: в values `HelmRelease` добавляют блок `config` с `apiVersion: controller.config.cert-manager.io/v1alpha1`, `kind: ControllerConfiguration` и `gatewayAPI: {enabled: true}`. Иначе `Challenge` зависнет. На стенде мы этот блок не включаем: cert-manager стартует в одном слое с Envoy Gateway, и пока CRD Gateway API не появились, контроллер с включённой опцией падает при запуске. В реальном домене cert-manager выносят в отдельный слой после Envoy Gateway через `dependsOn`, и тогда опция включается.

Отлаживайся на staging-адресе Let's Encrypt: у боевого есть лимиты, например 5 неудачных проверок на имя в час и 5 одинаковых сертификатов за 7 дней. Упрёшься и будешь ждать от минут до нескольких дней. У staging лимиты намного выше, но его сертификатам не доверяют.

Частая ошибка: думают, что Let's Encrypt проверяет сервер. Он проверяет, что ты управляешь доменом: отвечаешь по HTTP на это имя или можешь создать DNS-запись.

> **Главное:** Let's Encrypt проверяет не сервер, а владение доменом через HTTP-01 или DNS-01, и отлаживать нужно на staging.
{: .key}

### Где сертификаты в GitOps и мониторинг сроков

В git лежат `HelmRelease` cert-manager, `ClusterIssuer` и `Certificate`, но никогда не Secret с ключом: его создаёт оператор. Порядок применения задаёт `dependsOn` ([урок 9.3](03-gitops-flux.md)): сначала контроллер и CRD, потом издатели и сертификаты, потом приложение.

Сроки мониторят независимо от cert-manager: метрика `certmanager_certificate_expiration_timestamp_seconds` и внешняя проверка живого адреса (`probe_ssl_earliest_cert_expiry` у blackbox-экспортёра, [урок 8.4](../08-observability/04-blackbox-exporters.md)). Алерт дежурному ставят на 14 и 7 дней до конца. Порог нарочно меньше `renewBefore` (30 дней): пока всё работает, продление проходит задолго до алерта, а сработавший алерт значит, что оно не удалось. Пример правила:

{% raw %}
```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata: {name: cert-expiry, namespace: monitoring, labels: {release: kps}}
spec:
  groups:
    - name: certificates
      rules:
        - alert: CertificateExpiresSoon
          expr: (certmanager_certificate_expiration_timestamp_seconds - time()) < 14 * 86400
          for: 1h                        # не дёргать дежурного из-за кратких скачков
          labels: {severity: page}       # уходит дежурному
          annotations:
            summary: "Сертификат {{ $labels.name }} истекает меньше чем через 14 дней, автопродление не сработало"
        - alert: EndpointCertExpiresSoon
          expr: (probe_ssl_earliest_cert_expiry - time()) < 14 * 86400
          for: 1h
          labels: {severity: page}
          annotations:
            summary: "Эндпоинт {{ $labels.instance }} отдаёт сертификат с остатком меньше 14 дней"
```
{% endraw %}

> **Главное:** в git лежат издатели и `Certificate`, но не Secret с ключом, а сроки мониторят независимо от cert-manager.
{: .key}

### Где это встретится дальше

- В [уроке 9.5](05-cnpg.md) база данных тоже станет ресурсом в git, рядом с `Certificate`.
- В [уроке 9.7](07-platform-review.md) весь стенд будет разобран целиком, включая сроки сертификатов.

## Практика

Стенд: кластер kind `notes` из урока 9.3, Flux работает, репозиторий `notes-gitops` склонирован в `~/notes-gitops`. Запись `127.0.0.1 notes.lab` в `/etc/hosts` есть с урока 2.3.

### Задание 1. Ставим cert-manager через Flux

**Цель.** Установить cert-manager v1.21.2 тем же способом, что остальные контроллеры: `HelmRelease` в git.

**Предскажи:** сколько подов появится в namespace `cert-manager` и какие у них роли? Что произойдёт, если не включить установку CRD?

<details markdown="1">
<summary>Ответ</summary>

Три пода: `cert-manager` (основной контроллер), `cert-manager-cainjector` (вставляет CA в webhooks и CRD) и `cert-manager-webhook` (проверяет ресурсы при создании). Без CRD чарт поставится, но `kubectl apply` для `Certificate` даст ошибку, что такого типа ресурса нет.

</details>

**Разбор команд.**

- `mkdir -p` создаёт каталог вместе с недостающими родителями и не ругается, если он есть.
- `cat > файл <<'YAML' ... YAML` записывает всё между маркерами в файл. Кавычки вокруг `YAML` отключают подстановку переменных внутри текста.
- `kubectl wait --for=condition=Available deploy --all --timeout=180s` ждёт, пока все Deployment в namespace станут доступны, но не дольше трёх минут.

**Шаги.**

1. Создай каталог и файлы (значение `crds.enabled: true` заставляет чарт ставить CRD вместе с собой):

```bash
cd ~/notes-gitops
mkdir -p infrastructure/controllers/cert-manager

cat > infrastructure/controllers/cert-manager/namespace.yaml <<'YAML'
apiVersion: v1
kind: Namespace
metadata:
  name: cert-manager
YAML

cat > infrastructure/controllers/cert-manager/helmrelease.yaml <<'YAML'
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata:
  name: jetstack
  namespace: cert-manager
spec:
  interval: 1h
  url: https://charts.jetstack.io
---
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: cert-manager
  namespace: cert-manager
spec:
  interval: 10m
  chart:
    spec:
      chart: cert-manager
      version: "v1.21.2"          # версия закреплена, диапазоны и latest не используем
      sourceRef:
        kind: HelmRepository
        name: jetstack
  values:
    crds:
      enabled: true               # CRD ставим и обновляем вместе с чартом
      keep: true                  # при удалении релиза CRD (и сертификаты) не сносим
    # Поддержку Gateway API (config.gatewayAPI) на стенде не включаем: см. раздел про ACME
YAML
```

2. Если в `infrastructure/controllers/` есть `kustomization.yaml`, добавь в `resources` строки `cert-manager/namespace.yaml` и `cert-manager/helmrelease.yaml`. Если файла нет, создай его с этими двумя записями.
3. Отправь изменения и дождись Flux:

```bash
git add infrastructure/controllers && git commit -m "feat: cert-manager v1.21.2" && git push
flux reconcile kustomization infrastructure --with-source
kubectl -n cert-manager wait --for=condition=Available deploy --all --timeout=180s
kubectl -n cert-manager get pods
```

**Что должно получиться.**

```text
deployment.apps/cert-manager condition met
deployment.apps/cert-manager-cainjector condition met
deployment.apps/cert-manager-webhook condition met
NAME                                       READY   STATUS    RESTARTS   AGE
cert-manager-6d8f9c7b5-x4k2p               1/1     Running   0          70s
cert-manager-cainjector-7f5c8d9b6-m8n2q    1/1     Running   0          70s
cert-manager-webhook-5b7d6c8f4-t9v3r       1/1     Running   0          70s
```

**Как читать вывод:** `condition met` значит, что Deployment дождался нужного состояния. В таблице подов `READY 1/1` (один контейнер из одного готов) и `STATUS Running` нужны у всех трёх. Хэши в именах подов у тебя будут другие.

**Объясни себе.**
- Почему CRD нужно ставить раньше, чем создавать `Certificate`, и как это обеспечивает `dependsOn` из урока 9.3?
- Зачем `keep: true`? Что случится с сертификатами всего кластера, если CRD удалить?

**Типичные ошибки.**
- `no matches for kind "Certificate" in version "cert-manager.io/v1"`: CRD ещё нет. Чарт не поставился или `crds.enabled` не задан. Проверь `flux get helmrelease -n cert-manager`.
- `Internal error occurred: failed calling webhook "webhook.cert-manager.io"`: webhook ещё не готов. Подожди `Available` у `cert-manager-webhook` и повтори.

> Не понял, почему релиз не готов? Вставь в нейросеть вывод `kubectl -n cert-manager describe helmrelease cert-manager` и попроси назвать, на каком этапе (источник, чарт, установка) ошибка. Сверь ответ с выводом `flux get helmreleases -A`.
{: .ai}

### Задание 2. Собираем локальный CA

**Цель.** Описать цепочку `selfsigned` -> `notes-ca` (сертификат) -> `notes-ca` (издатель) и убедиться, что всё Ready.

**Предскажи:** сколько `ClusterIssuer` и сколько Secret в namespace `cert-manager` ты увидишь после применения? Почему Secret с корневым сертификатом лежит именно в `cert-manager`, а не в `notes`?

<details markdown="1">
<summary>Ответ</summary>

Два `ClusterIssuer` (`selfsigned` и `notes-ca`) и Secret `notes-ca` с корневым ключом. Для `ClusterIssuer` cert-manager ищет Secret в своём «cluster resource namespace», по умолчанию это `cert-manager`. Для `Issuer` (в одном namespace) Secret лежал бы рядом с ним.

</details>

**Разбор новых полей.** `isCA: true` помечает сертификат как способный подписывать другие. `duration: 8760h` это 8760 / 24 = 365 суток. `privateKey.algorithm: ECDSA` и `size: 256` выбирают тип ключа (эллиптические кривые: ключ короче RSA при той же стойкости). `selfSigned: {}` пустой блок: настроек у этого типа нет.

**Шаги.**

1. Создай файл конфигурации. Он попадает в слой `infrastructure/configs`, который по `dependsOn` применяется после контроллеров:

```bash
cd ~/notes-gitops
cat > infrastructure/configs/clusterissuer.yaml <<'YAML'
# 1. Самоподписанный издатель: нужен только для выпуска корня
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: selfsigned
spec:
  selfSigned: {}
---
# 2. Корневой сертификат нашего CA
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: notes-ca
  namespace: cert-manager
spec:
  isCA: true
  commonName: notes-lab-ca
  secretName: notes-ca
  duration: 8760h               # 1 год для учебного корня
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: selfsigned
    kind: ClusterIssuer
---
# 3. Издатель, который подписывает всё остальное корнем notes-ca
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: notes-ca
spec:
  ca:
    secretName: notes-ca
YAML
```

2. Добавь `clusterissuer.yaml` в `resources` файла `infrastructure/configs/kustomization.yaml`, закоммить, запушь и посмотри статус:

```bash
git add infrastructure/configs && git commit -m "feat: локальный CA на cert-manager" && git push
flux reconcile kustomization infrastructure-config --with-source
kubectl get clusterissuer
kubectl -n cert-manager get certificate,secret notes-ca
```

**Что должно получиться.**

```text
NAME         READY   AGE
notes-ca     True    12s
selfsigned   True    14s
NAME                                   READY   SECRET     AGE
certificate.cert-manager.io/notes-ca   True    notes-ca   13s
NAME               TYPE                DATA   AGE
secret/notes-ca    kubernetes.io/tls   3      13s
```

**Как читать вывод:** `READY True` у издателя значит, что он нашёл ключ и может подписывать. У Secret `TYPE kubernetes.io/tls` и `DATA 3`: три ключа (`tls.crt`, `tls.key`, `ca.crt`).

**Дополнительно, прочитать статус подробно.** `kubectl -n cert-manager describe certificate notes-ca` печатает полное описание объекта. Смотри на два места. Блок `Status` -> `Conditions`: строка `Type: Ready`, `Status: True` и `Message: Certificate is up to date and has not expired`. И блок `Events` в самом конце: `Issuing`, `Generated`, `Requested` и снова `Issuing` с сообщением `The certificate has been successfully issued` (порядок, в котором cert-manager делал работу). Если `Ready False`, именно здесь будет причина.

**Объясни себе.**
- Что произойдёт, если создать `ClusterIssuer notes-ca` раньше, чем появится Secret `notes-ca`? Как это будет выглядеть в `READY`?

**Типичные ошибки.**
- `Error initializing issuer: secrets "notes-ca" not found`: издатель создан до корня или Secret в другом namespace. Проверь `kubectl describe clusterissuer notes-ca`, положи `Certificate` в `cert-manager`.
- `certificate.cert-manager.io/notes-ca   False`: смотри `kubectl -n cert-manager describe certificate notes-ca`, в Events будет причина (часто `Issuer "selfsigned" not found`).

> Не понял, почему издатель не готов? Вставь в нейросеть вывод `kubectl describe clusterissuer notes-ca` и попроси назвать звено цепочки, где ошибка. Сверь ответ с лестницей объектов из теории.
{: .ai}

### Задание 3. Выпускаем `notes-tls` и меняем Gateway на него

Манифесты выпуска сертификата собери по образцу. Проследи связь имени в Certificate, ссылки на Issuer и Secret, который читает Gateway; затем проверь сам сертификат и HTTPS-ответ. Внутренний код контроллера разбирать не нужно, а готовность ресурсов и обновление сертификата в опыте с продлением нужно уметь проверить.

**Цель.** Заменить Secret, созданный командой в 5.4, на Certificate и убедиться, что Gateway работает без ручных шагов.

**Предскажи:** cert-manager найдёт уже существующий Secret `notes-tls`, созданный руками. Перезапишет он его или откажется? От чего это зависит?

<details markdown="1">
<summary>Ответ</summary>

Правило одно: ручной Secret удаляем до применения `Certificate`. Что именно сделает cert-manager с уже лежащим Secret, зависит от его содержимого: подходящий по ключу и именам он может принять как готовый и не перевыпустить (тогда в нём не будет `ca.crt` от нашего CA), неподходящий перезапишет. Полагаться на это нельзя, поэтому ручное и автоматическое не смешиваем.

</details>

**Разбор команд.**

- `-o jsonpath='{.data}'` вытаскивает из ответа только нужное поле (путь в дереве ресурса). `| jq 'keys'` печатает имена ключей словаря: значения (сам ключ и сертификат) на экран не попадают.
- `{.spec.listeners[?(@.name=="https")]...}` выбирает listener с именем `https` из списка. `ca\.crt` с обратной косой чертой нужен, потому что в имени ключа есть точка.
- `base64 -d` расшифровывает base64: Secret хранит данные в этой кодировке. Это не шифрование, а способ записать байты текстом.
- `curl --cacert файл` доверяет указанному корню; `-sS` без прогресса, но с ошибками.

**Шаги.**

1. Удали старый Secret из 5.4 и опиши Certificate. Добавь его в тот же `clusterissuer.yaml` или в отдельный `certificate.yaml` в `infrastructure/configs`:

```bash
cd ~/notes-gitops
kubectl -n notes delete secret notes-tls --ignore-not-found

cat > infrastructure/configs/certificate.yaml <<'YAML'
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: notes-tls
  namespace: notes
spec:
  secretName: notes-tls          # Gateway уже ссылается на этот Secret (listener 443)
  duration: 2160h                # 90 дней
  renewBefore: 720h              # продлевать за 30 дней до конца
  dnsNames:
    - notes.lab
  privateKey:
    algorithm: ECDSA
    size: 256
    rotationPolicy: Always       # при продлении генерируется новый ключ
  issuerRef:
    name: notes-ca
    kind: ClusterIssuer
YAML
```

2. Добавь `certificate.yaml` в `kustomization.yaml` этого каталога, закоммить, запушь, дождись выпуска:

```bash
git add infrastructure/configs && git commit -m "feat: Certificate notes-tls вместо ручного Secret" && git push
flux reconcile kustomization infrastructure-config --with-source
kubectl -n notes get certificate notes-tls   # повтори, пока объект не появится
kubectl -n notes wait --for=condition=Ready certificate/notes-tls --timeout=60s
kubectl -n notes get certificate notes-tls
kubectl -n notes get secret notes-tls -o jsonpath='{.data}' | jq 'keys'
```

3. Проверь, что Gateway использует секрет, и открой сайт с доверием к нашему CA. Корневой сертификат берём прямо из Secret:

```bash
kubectl -n notes get gateway notes-gw -o jsonpath='{.spec.listeners[?(@.name=="https")].tls.certificateRefs[0].name}'; echo
kubectl -n notes get secret notes-tls -o jsonpath='{.data.ca\.crt}' | base64 -d > /tmp/notes-ca.crt
curl -sS --cacert /tmp/notes-ca.crt https://notes.lab/healthz
```

**Что должно получиться.**

```text
certificate.cert-manager.io/notes-tls condition met
NAME        READY   SECRET      AGE
notes-tls   True    notes-tls   9s
[
  "ca.crt",
  "tls.crt",
  "tls.key"
]
notes-tls
{"status":"ok"}
```

**Как читать вывод:** три ключа в Secret это результат выпуска. Имя `notes-tls` во второй команде подтверждает, что Gateway ссылается на нужный Secret. `{"status":"ok"}` значит, что цепочка доверия сошлась.

**Объясни себе.**
- Почему `curl` без `--cacert` теперь выдаёт ошибку, хотя сертификат «правильный»? Кто в этой цепочке не доверяет кому?
- Что изменилось для Gateway при замене Secret: манифест Gateway правился или нет? Почему это удобно?

**Типичные ошибки.**
- `curl: (60) SSL certificate problem: unable to get local issuer certificate`: клиент не знает корень. Добавь `--cacert /tmp/notes-ca.crt`. Не лечи флагом `-k`: он отключает проверку целиком.
- `Error from server (NotFound): certificates.cert-manager.io "notes-tls" not found` на `kubectl wait`: Flux ещё не применил файл. Выполни `flux reconcile ... --with-source`, дождись, что `get certificate` показывает объект, и повтори `wait`.
- Certificate висит `Ready False` или в Secret нет `ca.crt`: остался ручной `notes-tls`, ты забыл его удалить. Удали и подожди пару секунд.
- Под cert-manager в `CrashLoopBackOff` с жалобой на отсутствие CRD Gateway API: в values включён `gatewayAPI` раньше, чем появился Envoy Gateway. На стенде эту опцию не включаем.

> Попроси нейросеть объяснить вывод `openssl x509 -noout -subject -issuer -dates` по полям и найти срок жизни. Проверь расчёт сам: сколько суток между `notBefore` и `notAfter`.
{: .ai}

### Задание 4. Шаг проекта: cert-manager в `notes-gitops`

**Цель.** Закрепить всё в git, чтобы `notes-tls` выпускался и продлевался без человека, а состояние воспроизводилось из репозитория.

**Предскажи:** ты удалишь Secret `notes-tls` руками. Что станет с Gateway и что сделает cert-manager?

<details markdown="1">
<summary>Ответ</summary>

cert-manager заметит, что Secret пропал, и выпустит сертификат заново: желание описано в `Certificate`, а не в Secret. Gateway на несколько секунд останется без сертификата, потом подхватит новый. Это и есть смысл «Secret это результат, а не источник правды».

</details>

**Шаги.**

1. Проверь, что структура `notes-gitops` совпадает с эталоном (`cert-manager/` в `controllers`, `clusterissuer.yaml` и `certificate.yaml` в `configs`), а в `k8s/base/` из репозитория `notes` больше нет Secret `notes-tls` (для платформы он заменён Certificate):

```bash
cd ~/notes-gitops
grep -rln '^kind: Secret' ~/notes/k8s    # файлы с Secret: среди них не должно быть notes-tls
git ls-files infrastructure | grep -E 'cert-manager|clusterissuer|certificate'
flux get kustomizations
flux get helmreleases -A
```

Если среди найденных файлов есть Secret `notes-tls` (проверь `grep -l 'name: notes-tls' <файл>`), убери его из git: `git -C ~/notes rm <файл>` и закоммить. Ссылка на `notes-tls` в Gateway (`certificateRefs`) нормальна: Gateway лишь читает этот Secret, а создаёт его теперь cert-manager.

2. Обнови зеркало эталона в `~/notes/gitops` (как в 9.3) и закоммить. Сам cert-manager живёт в `~/notes-gitops`, а `~/notes` остаётся единственным репозиторием курса, поэтому тег состояния проекта `v0.7.0` ставим на него: зеркало в `gitops/` фиксирует ту же конфигурацию:

```bash
rsync -a --exclude .git ~/notes-gitops/ ~/notes/gitops/
cd ~/notes && git add gitops && git commit -m "gitops: cert-manager (урок 9.4)"
git tag -a v0.7.0 -m "9.4: cert-manager"
```

Конфигурация лежит в твоём репозитории `~/notes-gitops`. Версии, которые ты закрепил (cert-manager, Flux, чарты), сами не обновятся: в работе за новыми версиями следят Renovate или Dependabot, они присылают PR, который ты читаешь и сливаешь.

**Что должно получиться.**

```text
infrastructure/configs/certificate.yaml
infrastructure/configs/clusterissuer.yaml
infrastructure/controllers/cert-manager/helmrelease.yaml
infrastructure/controllers/cert-manager/namespace.yaml
NAME                    REVISION        SUSPENDED   READY   MESSAGE
apps                    main@sha1:...   False       True    Applied revision: main@sha1:...
flux-system             main@sha1:...   False       True    Applied revision: main@sha1:...
infrastructure          main@sha1:...   False       True    Applied revision: main@sha1:...
infrastructure-config   main@sha1:...   False       True    Applied revision: main@sha1:...
```

**Как читать вывод:** в колонках `REVISION` у тебя будут настоящие хэши; главное, чтобы все Kustomization были `READY True` и на одной ревизии.

**Объясни себе.**
- Какой долг проекта закрыт этим уроком, а какой остался (подсказка: `--cacert` на каждом клиенте)?
- Что было бы, если бы `Certificate` применился раньше cert-manager?

**Типичные ошибки.**
- `kustomize build failed: ... file not found`: ресурс не добавлен в `kustomization.yaml` или неверный путь.
- `dependency 'flux-system/infrastructure' is not ready`: контроллеры ещё не Ready; подожди или смотри `flux get hr -A`.

### Задание 5. Принудительное продление

**Цель.** Увидеть продление своими глазами: сертификат меняется на месте, а Gateway подхватывает его без правки манифестов.

**Предскажи:** изменится ли после `cmctl renew` дата `notBefore` и серийный номер сертификата, который отдаёт `notes.lab`? Придётся ли перезапускать Gateway?

<details markdown="1">
<summary>Ответ</summary>

Изменятся и дата `notBefore`, и серийный номер: это новый сертификат. Перезапуск не нужен, Envoy Gateway сам следит за Secret.

</details>

**Шаги.**

1. Запомни, что отдаёт сервер сейчас:

```bash
echo | openssl s_client -connect notes.lab:443 -servername notes.lab 2>/dev/null | openssl x509 -noout -serial -dates
```

2. Запусти продление. Если `cmctl` нет, удали Secret: cert-manager выпустит его заново:

```bash
cmctl renew notes-tls -n notes     # или: kubectl -n notes delete secret notes-tls
kubectl -n notes wait --for=condition=Ready certificate/notes-tls --timeout=60s
```

3. Повтори команду из шага 1 (через несколько секунд, пока Envoy подхватит файл) и сравни.

**Что должно получиться:** другой `serial` и новая `notBefore`, `notAfter` сдвинулась соответственно.

**Типичные ошибки.**
- Вывод не изменился: Gateway ещё не перечитал Secret, подожди 10-20 секунд и повтори.
- `cmctl: command not found`: поставь `cmctl` или используй вариант с удалением Secret.

## Сломай и почини

Скачай скрипт и запусти сценарий. Не читай его: причину нужно найти диагностикой. Нужен кластер из заданий 1-3. Читать скрипт перед запуском мы пропускаем только на время этого упражнения: здесь тренируется диагностика, а скрипт лежит в репозитории курса. В реальной работе скрипт из сети всегда читают до запуска, закрепляют хеш коммита и сверяют контрольную сумму.

```bash
curl -fsSL -o /tmp/break-9.4.sh https://raw.githubusercontent.com/distinguished-sre/learning/main/devops/project/notes/break/9.4/break.sh
bash /tmp/break-9.4.sh 1     # 1, 2, 3 или random
```

Починка: `bash /tmp/break-9.4.sh fix` (только после собственной попытки).

### Симптом

Сертификат не выпускается (`READY False`), либо `curl` к `https://notes.lab` выдаёт ошибку сертификата, либо сертификата в Secret нет вовсе. Начни с фактов, а не с догадок.

### Гипотезы

- Издатель: его нет, он не Ready или указан не тот `kind` или имя.
- Имена: в сертификате нет домена, по которому ты приходишь (SAN).
- Оператор: cert-manager не работает, и никто не выпускает и не продлевает.
- Потребитель: Gateway ссылается на другой Secret или не перечитал новый.

### Проверки

Идём по цепочке сверху вниз: `Certificate`, `CertificateRequest`, `Order`, `Challenge` (последние два только для ACME).

```bash
kubectl -n notes get certificate,certificaterequest
kubectl -n notes describe certificate notes-tls | sed -n '/Events/,$p'
kubectl get clusterissuer
kubectl -n cert-manager get pods
echo | openssl s_client -connect notes.lab:443 -servername notes.lab 2>/dev/null | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
```

Разбор: `sed -n '/Events/,$p'` печатает только хвост вывода, начиная со строки с `Events`, а там причина. `-ext subjectAltName` показывает список имён сертификата.

Правило: `describe` самого нижнего ресурса цепочки почти всегда содержит причину дословно.

### Исправление

<details markdown="1">
<summary>Разбор сценариев</summary>

**Сценарий 1. Issuer not found.** `Certificate` не Ready, `CertificateRequest` в `Pending` с сообщением `Referenced "ClusterIssuer" not found: clusterissuer.cert-manager.io "notes-ca-typo" not found`. Причина: опечатка в `issuerRef.name`. В git всё верно, сломан только объект в кластере, а скрипт приостановил слой `infrastructure-config`. Исправление: `flux resume kustomization infrastructure-config` вернёт `issuerRef` из git, после чего `kubectl get certificate` покажет `True`.

**Сценарий 2. Не тот SAN.** Сертификат `Ready True`, но `curl --cacert /tmp/notes-ca.crt` пишет `SSL: no alternative certificate subject name matches target host name 'notes.lab'`, а `-ext subjectAltName` показывает другое имя. Причина: в `dnsNames` не то имя. Исправление: тот же `flux resume kustomization infrastructure-config`, cert-manager увидит `dnsNames: [notes.lab]` и выпустит новый сертификат.

**Сценарий 3. Оператор остановлен.** Secret `notes-tls` нет, Gateway жалуется на это, а новый не появляется. `Certificate` при этом может по-прежнему показывать `Ready True`: статус некому обновить. Причина: `cert-manager` отмасштабирован до нуля. Проверка: `kubectl -n cert-manager get pods`. Исправление: `kubectl -n cert-manager scale deployment cert-manager --replicas=1`, оператор создаст Secret заново. Потом `flux resume kustomization infrastructure-config`.

**Общий вывод:** сначала `describe` нижнего ресурса цепочки, потом издатель, потом сам сервер через `openssl s_client`. Для боевого ACME добавляются сценарии `Challenge pending` (закрыт порт 80, неверный DNS, отладка на staging) и слишком короткий `duration`: см. вопросы ниже.

</details>

## ИИ в помощь

Нейросеть хорошо читает ошибки TLS и описания ресурсов cert-manager, но путает версии API и поля. Общие правила: [ИИ-помощник](../../load-tester/ai.md). Настоящие значения секретов в запрос не вставляй: заменяй их на `CHANGE_ME`.

**Задача:** понять ошибку клиента.

```text
Клиент вернул ошибку: <вставь текст ошибки curl или браузера>. Сертификат выпущен cert-manager для `notes.lab` локальным CA. Объясни, какая из четырёх проверок (имя, срок, подпись, доверие) упала, и как это проверить командой `openssl`.
```
{: .wrap}

**Проверь ответ:** сверь с четырьмя проверками из теории и повтори `openssl s_client` сам. Типичная ошибка: совет перевыпустить сертификат, когда на деле клиенту просто не передан корень CA.

**Задача:** составить Certificate.

```text
Напиши `Certificate` cert-manager для имён `notes.lab` и `api.notes.lab`, издатель `ClusterIssuer notes-ca`, Secret `notes-tls`, срок 90 дней, продление за 30.
```
{: .wrap}

**Проверь ответ:** проверь `duration: 2160h` и `renewBefore: 720h`, оба имени в `dnsNames` и `kind: ClusterIssuer`. Типичная ошибка: нейросеть пишет срок в днях или забывает один `dnsNames`.

**Задача:** найти причину невыпущенного сертификата.

```text
`Certificate` в `Ready False`. Вот вывод `describe`:
<вставь Events>.
Составь лестницу проверок от Certificate вниз и скажи, на каком объекте искать первую ошибку.
```
{: .wrap}

**Проверь ответ:** нужные объекты это `CertificateRequest`, а для ACME ещё `Order` и `Challenge`. Типичная ошибка: совет удалить и пересоздать `Certificate`, не прочитав причину.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| сертификат | файл, связывающий имя сервера с его открытым ключом и подписанный издателем |
| закрытый ключ (`tls.key`) | секретная часть пары, никому не отдаётся |
| SAN | список имён (доменов), для которых выдан сертификат |
| CA (центр сертификации) | тот, кто подписывает сертификаты, и кому доверяют |
| цепочка доверия | сертификат, подписанный CA, а тот подписан корневым, которому клиент верит |
| CRD | описание нового типа ресурса в Kubernetes |
| контроллер, оператор | программа в кластере, которая сверяет желаемое с фактическим и исправляет разницу |
| cert-manager | оператор, выпускающий и продлевающий сертификаты |
| Issuer / ClusterIssuer | «кто подписывает»: в одном namespace или на весь кластер |
| Certificate | заявка: имена, срок, издатель, куда положить результат |
| CertificateRequest | один запрос на подпись (создаёт cert-manager) |
| ACME | протокол автоматического выпуска (Let's Encrypt) |
| Order, Challenge | заказ и проверка владения доменом в ACME |
| HTTP-01 / DNS-01 | проверка через порт 80 / через TXT-запись в DNS |
| wildcard | сертификат на все поддомены (`*.example.com`) |
| `duration`, `renewBefore` | срок жизни и за сколько до конца продлевать |
| `--cacert` | флаг curl: доверять указанному корневому сертификату |
| staging | тестовый адрес Let's Encrypt без жёстких лимитов |
| trust store | список корневых сертификатов, которым доверяет клиент (система, браузер) |
| `kubernetes.io/tls` | тип Secret с обязательными ключами `tls.crt` и `tls.key` |
| `certificateRefs` | поле listener Gateway: из какого Secret брать сертификат |
| base64 | способ записать байты буквами, не шифрование |
| `rotationPolicy` | менять ли закрытый ключ при продлении |
| dnsNames | поле Certificate: список имён, для которых выпускается сертификат |
| Events | последние события объекта в конце вывода `kubectl describe`, первое место для поиска причины |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- cert-manager v1.21.2 (Helm-чарт jetstack, `crds.enabled: true`), Flux v2.9.5, Envoy Gateway v1.9.2, Kubernetes из `kind/kind.yaml` курса.
- В этой редакции кластер не запускался: выводы команд сверены с документацией и предыдущей редакцией, `break.sh` проверен `shellcheck` и чтением.
- Let's Encrypt (ACME v2) показан для реального домена, в стенде не применяется.

## Итог урока: ты умеешь

- [ ] умею объяснить, чем `Certificate` отличается от Secret и кто из них пишется в git
- [ ] умею поставить cert-manager через `HelmRelease` с закреплённой версией и CRD
- [ ] умею собрать локальный CA: `selfsigned`, корень `notes-ca`, `ClusterIssuer notes-ca`
- [ ] умею выпустить `notes-tls` для Gateway и проверить его через `curl --cacert`
- [ ] умею читать `Certificate`, `CertificateRequest`, `Challenge` при диагностике
- [ ] умею проверить срок и имена отдаваемого сертификата через `openssl s_client`
- [ ] умею описать HTTP-01 и DNS-01 и выбрать подходящий для wildcard

**Дальше:** [Урок 9.5: CloudNativePG: PostgreSQL-оператор](05-cnpg.md)
