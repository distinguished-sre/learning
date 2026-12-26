---
layout: lesson
title: "Ansible: роли и деплой «Заметок» одним запуском"
topic: 7
lesson: "7.6"
time: "2 ч"
---

## Зачем это нужно

Плейбук (playbook, файл с описанием настройки сервера, [урок 7.5](05-ansible-playbooks.md)) на 200 строк, где смешаны Docker, конфиги, пароли и запуск приложения, никто не хочет читать и никто не решается менять.

Главная опасность такого «монолита»: где-то посередине лежит строка

```text
      notes_db_password: "qwerty-notes-2026"
```

Пароль базы данных (БД) записан открытым текстом и вместе с файлом попадёт в Git ([урок 3.4](../03-git-ci/04-quality-security-ci.md)).

На работе такой файл разбирают на роли (roles). Роль это папка с понятной структурой про одно дело: «поставить Docker», «развернуть приложение». Её берут на десятки серверов, не копируя текст. А секреты шифруют инструментом Ansible Vault.

В этом уроке ты соберёшь две роли и запустишь «Заметки» на чистой виртуальной машине (ВМ) одной командой, а пароль БД будет лежать в зашифрованном файле.

Шаг проекта: в `~/notes/infra/ansible/` появятся роли `docker` и `notes` и зашифрованный `group_vars/all/vault.yml`; `ansible-playbook site.yml` поднимает «Заметки» на ВМ.

## Что нужно знать

- [Урок 7.4: инвентарь, модули, ad-hoc](04-ansible-basics.md) - inventory, `ansible.cfg`, доступ по SSH
- [Урок 7.5: плейбуки, handlers и Jinja2](05-ansible-playbooks.md) - `tasks`, `notify`, шаблоны `.j2`, идемпотентность
- [Урок 7.2: переменные, ВМ и outputs](02-terraform-vm-variables.md) - откуда берётся IP ВМ
- [Урок 4.5: Compose с PostgreSQL](../04-docker/05-compose-postgres.md) - `compose.yml`, `.env`, healthcheck
- [Урок 6.3: деплой на ВМ](../06-cloud/03-deploy-notes-vm.md) - что мы автоматизируем: pull образа и `up -d`
- [Урок 1.3: права и пользователи](../01-linux/03-users-permissions.md) - владелец и режим файла `.env` (640)

## Картина целиком

Представь небольшой ресторан. **Инструкции по станциям** («горячий цех», «раздача») лежат каждая в своей папке: это **роли**. **Меню на сегодня** говорит, какие станции работают и в каком порядке: это **плейбук** `site.yml`. Есть ещё настройки (сколько порций) и **сейф с кодами от склада**: это **переменные** и **vault**.

```mermaid
flowchart TD
    %% look file: S T DF TP G V | app: N D | main: N
    S["site.yml<br>меню: роли на серверах"] -->|"roles: notes"| N["roles/notes<br>роль приложения"]
    N -->|"meta/main.yml: зависит от"| D["roles/docker<br>роль Docker на сервере"]
    N --- T["tasks/main.yml<br>каталоги, .env, compose, /readyz"]
    N --- DF["defaults/<br>значения по умолчанию, самые слабые"]
    N --- TP["templates/<br>notes.env.j2, compose.yml.j2"]
    G["group_vars/all/vars.yml<br>notes_db_password"] -->|"ссылка"| V["group_vars/all/vault.yml<br>зашифрован"]
    V -->|"расшифровка: ~/.notes-secrets"| N
```

Ещё на схеме есть **зависимость роли** (запись «перед мной выполни роль docker»). А стек Compose поднимает модуль из **коллекции** (collection), пакета с дополнительными модулями.

## Теория

{% raw %}

### Зачем плейбуку роли

Пока задач десять, одного плейбука хватает. Когда их шестьдесят, а серверов разных видов пять, нужную строку трудно найти, кусок «поставь Docker» приходится копировать в другой проект, а проверить его отдельно нельзя.

Роль это такая «станция» из ресторана: каталог с заранее оговорённой структурой. Ansible сам ищет файлы в нужных подкаталогах. Если в плейбуке написано `roles: [notes]`, он идёт в `roles/notes/`:

```text
roles/notes/
  tasks/main.yml       # задачи: точка входа, выполняются сверху вниз
  handlers/main.yml    # обработчики: реакции на notify (урок 7.5)
  templates/           # шаблоны .j2: бланки с пустыми местами для значений
  files/               # статичные файлы: копируются как есть, без подстановок
  defaults/main.yml    # значения по умолчанию: самый низкий приоритет
  vars/main.yml        # «жёсткие» значения роли: высокий приоритет
  meta/main.yml        # метаданные и зависимости от других ролей
```

Все подкаталоги необязательны. Модуль `template` без пути берёт файл из `templates/` своей роли, а `copy` из `files/`, поэтому пишут просто `src: notes.env.j2`.

Плейбук сжимается до списка ролей:

```yaml
- name: Настройка сервера «Заметки»   # название play для вывода
  hosts: notes                         # на каких серверах (группа из inventory, урок 7.4)
  become: true                         # выполнять с правами root (урок 7.4)
  roles:
    - docker                           # сначала поставить Docker
    - notes                            # потом развернуть приложение
```

Роли выполняются по порядку сверху вниз, а handlers срабатывают в конце play, как в уроке 7.5. То, что там было тремя плейбуками (`base.yml`, `docker.yml`, `config.yml`), теперь живёт в двух ролях.

> **Прикинь сам:** В плейбуке `roles: [notes, docker]`, а роли `notes` нужен Docker. Что произойдёт?
{: .predict}

Роль `notes` пойдёт первой, Docker ещё нет, и запуск стека упадёт. Помогает не только перестановка: записав в `roles/notes/meta/main.yml` строку `dependencies: [{role: docker}]`, ты заставишь Ansible выполнять `docker` перед `notes` при любом порядке в списке.

Осторожно: роль сама никуда не запускается, её подключают из плейбука. Плейбук отвечает, где и что выполнить, роль отвечает, как настроить одну вещь.

> **Главное:** роль это каталог с заранее оговорённой структурой: Ansible сам находит в нём задачи, шаблоны и значения; роль делает одно дело, а плейбук говорит, где и в каком порядке её запускать.
{: .key}

### defaults и vars: два места для значений внутри роли

Роль должна работать «из коробки», но часть настроек пользователь захочет менять: тег образа, порт, каталог.

Значения из `defaults/main.yml` самые слабые: их перекрывает `group_vars`, `host_vars`, `-e` и почти всё остальное. Значения из `vars/main.yml` сильные: снаружи их перебьёт разве что `-e` и немногие другие источники. Поэтому всё, что пользователь роли может захотеть поменять, кладёшь в `defaults/`, а в `vars/` только то, что менять нельзя.

Пример: в роли `notes` лежит `defaults/main.yml`:

```yaml
notes_tag: "0.4.1"                   # тег образа; latest не используем
notes_image: "ghcr.io/CHANGE_ME/notes"
notes_dir: /opt/notes                # где лежит compose.yml
notes_env_dir: /etc/notes            # где лежит .env (конфиг)
```

Пользователь роли пишет в `group_vars/all/vars.yml` строку `notes_tag: "0.4.2"`, и задеплоится `0.4.2`, а роль менять не пришлось. Стоял бы `notes_tag` в `vars/`, эта правка не сработала бы.

А в `vars/main.yml` той же роли лежит `notes_internal_port: 8080`: на этом порту приложение слушает внутри контейнера, он зашит в образ.

> **Прикинь сам:** Куда в роли положить тег образа `notes_tag` и внутренний порт приложения 8080: в `defaults` или в `vars`?
{: .predict}

Тег в `defaults`: это настройка пользователя. Порт в `vars`: он зашит в образ.

Осторожно: если класть всё в `vars/` «чтобы наверняка», ни один параметр не перебить обычными средствами.

> **Главное:** всё, что пользователь может захотеть поменять, кладут в `defaults/main.yml`; в `vars/` только то, что роль менять не позволяет.
{: .key}

### Зависимости ролей: meta/main.yml

Приложению нужен Docker. Если порядок держится только на плейбуке, его легко сломать: переставить строки или запустить роль отдельно. Зависимость записывает эту связь внутри самой роли.

В `roles/notes/meta/main.yml`:

```yaml
dependencies:
  - role: docker
```

Сначала Ansible выполняет роли из `dependencies`, затем саму роль. Роль, подключённая несколько раз с одинаковыми параметрами, выполнится один раз.

Проверить порядок можно командой `ansible-playbook site.yml --list-tasks`: она ничего не запускает и печатает задачи, сначала `docker : ...`, затем `notes : ...`.

> **Прикинь сам:** Задача Compose упала с «Docker not found», а в `site.yml` только `roles: [notes]`. Где смотреть первым делом?
{: .predict}

В `roles/notes/meta/main.yml`: на месте ли `dependencies` с ролью `docker`. Затем по `--list-tasks`, что эти задачи идут раньше `notes`.

> **Главное:** `dependencies` в `meta/main.yml` выполняются до самой роли, один раз; саму роль `docker` по-прежнему можно подключить отдельно.
{: .key}

### Приоритет переменных: кто победил

Одну переменную можно задать в десятке мест. Не зная порядка, легко отправить в боевой запуск не тот тег образа.

Вот основной порядок от слабого к сильному (полная таблица в документации Ansible длиннее):

```mermaid
flowchart LR
    %% look ok: G | main: G
    A["defaults роли"] --> B["group_vars/all"] --> C["group_vars/группа"] --> D["host_vars"]
    D --> E["vars в плейбуке"] --> F["vars роли"] --> G["-e в команде<br>сильнее всех"]
```

`group_vars/` лежит рядом с инвентарём или плейбуком: `group_vars/notes.yml` действует на группу, `group_vars/all/` на все серверы, а `host_vars/` на один. `-e` (extra vars) задаёт значение прямо в команде и побеждает всё. Он удобен для разовой правки и опасен тем, что «временный» `-e` в скрипте CI живёт годами.

Если результат неожиданный, спроси у Ansible итоговое значение: задача `ansible.builtin.debug` с `var: notes_tag` в плейбуке (запусти по тегу, чтобы выполнилась только она). Ad-hoc команда `ansible -m debug -a "var=notes_tag" notes` не годится: она не загружает роли, поэтому не видит их `defaults` и `vars` и переменные плейбука.

> **Прикинь сам:** `notes_tag` задан в `defaults` как 0.4.1 и в `group_vars/all` как 0.4.0, запуск без `-e`. Какой тег уйдёт?
{: .predict}

0.4.0: `group_vars` сильнее `defaults`. С `-e notes_tag=0.4.2` победит 0.4.2.

Осторожно: `vars` роли и `vars` плейбука оба сильные, но не равны: `vars` роли сильнее.

> **Главное:** порядок от слабого к сильному: defaults, group_vars, host_vars, vars плейбука, vars роли, `-e`; побеждает то, что ближе к командной строке, а не к файлу с задачей.
{: .key}

Пароли тоже переменные, но открытым текстом их хранить нельзя.

### Ansible Vault: секреты в git в зашифрованном виде

Пароль БД нужен плейбуку, плейбук лежит в Git, а история Git хранит всё вечно. **Ansible Vault** позволяет положить секрет в репозиторий в зашифрованном виде.

Команда `ansible-vault encrypt файл` шифрует файл паролем, и тем же паролем он расшифровывается. При запуске Ansible расшифровывает значения в памяти и подставляет в шаблоны. Обычная схема из двух файлов в `group_vars/all/`:

```text
group_vars/all/vars.yml     открытый:   notes_db_password: "{{ vault_notes_db_password }}"
group_vars/all/vault.yml    ЗАШИФРОВАН: vault_notes_db_password: "<секрет>"
```

Открытый `vars.yml` содержит только ссылку, поэтому `grep notes_db_password -r .` покажет, где переменная используется. Префикс `vault_` подсказывает, откуда значение.

Пароль от vault хранится вне репозитория, в `~/.notes-secrets/ansible-vault-pass` с правами 600, а путь указан в `ansible.cfg` строкой `vault_password_file`. Это осознанный долг: при смене ноутбука файл надо перенести. Централизованное хранение появится в теме 9 (HashiCorp Vault, [урок 9.1](../09-secrets-gitops/01-secrets-problem-vault.md)).

Полезные команды: `ansible-vault view файл` показывает содержимое, `ansible-vault edit файл` правит, `ansible-vault rekey файл` меняет пароль, `ansible-vault encrypt_string 'секрет' --name имя` зашифровывает одну строку для вставки прямо в YAML.

```mermaid
flowchart TD
    %% look file: V T | warn: F
    V["vault.yml в git<br>зашифрован"] --> M["Расшифровка в памяти<br>пароль из ~/.notes-secrets/ansible-vault-pass"]
    M --> T["Шаблон<br>notes.env.j2"]
    T -->|"SSH"| F["/etc/notes/notes.env на ВМ<br>открытым текстом, права 0640"]
```

Зашифрованный файл начинается так:

```text
$ANSIBLE_VAULT;1.1;AES256
36323431386533613538323261353762313331366335363330333462303836666436396264316531
...
```

По `git diff` пароль не прочитать, но и не понять, какая переменная поменялась. И защищает vault репозиторий, а не сервер: на ВМ пароль окажется в `/etc/notes/notes.env` открытым текстом.

А чтобы пароль не попал в вывод Ansible и в лог, у задачи ставят `no_log: true`: вместо параметров и результата будет `censored`.

<details markdown="1">
<summary>Для любопытных: сменить пароль БД и дать пароль vault в CI</summary>

Сменить пароль БД. Изменить переменную в `vault.yml` мало: `POSTGRES_PASSWORD` читается только при первой инициализации тома, у работающей базы пароль не поменяется, и приложение перестанет подключаться. Порядок такой (команды `docker` выполняются на ВМ):

1. Сделай резервную копию: `sudo docker compose -f /opt/notes/compose.yml exec -T db pg_dump -U notes notes > notes-backup.sql` (проверь, что файл не пустой).
2. Смени пароль в работающей БД: `sudo docker compose -f /opt/notes/compose.yml exec db psql -U notes -d notes`, внутри `ALTER USER notes PASSWORD '<новый пароль>';`.
3. Впиши новый пароль в `vault.yml` (`ansible-vault edit`).
4. Выкати роль: `ansible-playbook site.yml`.

Пароль vault в CI. На сервере сборки нет твоего `~/.notes-secrets`, поэтому пароль vault кладут в секрет самого CI (раздел секретов в настройках пайплайна). Перед запуском пайплайн пишет его во временный файл и удаляет после: `printf '%s' "$VAULT_PASS" > .vp && chmod 600 .vp && ansible-playbook site.yml --vault-password-file .vp; rm -f .vp`. Если у тебя несколько vault с разными паролями (например, для dev и prod), каждому дают метку: `ansible-vault encrypt --vault-id prod@prompt файл`, а при запуске перечисляют `--vault-id prod@путь_к_файлу`.

</details>

> **Прикинь сам:** ты закоммитил зашифрованный `vault.yml`, а файл с паролем vault случайно тоже попал в Git. Что с защитой?
{: .predict}

Защиты нет: ключ лежит рядом с замком, и история Git его хранит. Сначала меняют настоящие секреты (пароль БД, токены), потом делают `rekey` для будущих коммитов и убирают ключ из репозитория. Старые коммиты утёкший пароль расшифрует, поэтому одной смены пароля vault мало.

Осторожно: если пароль vault потерян, расшифровать файл нечем, его создают заново.

> **Главное:** Vault шифрует файл для хранения в git, пароль от него лежит вне репозитория; защищается репозиторий, а не сервер.
{: .key}

### Права на секретный файл

После расшифровки пароль лежит в файле `.env` на ВМ. Если его читают все, пароль БД получит любой пользователь и процесс.

Режим `0640` ([урок 1.3](../01-linux/03-users-permissions.md)): владелец читает и пишет, группа читает, остальные ничего. Владелец `root`, группа `notes`. Режим пиши в самой задаче `template`: без `mode` новый файл получит права по системной маске `umask`, обычно `0644`, то есть читаемые всеми. Каталог `/etc/notes` получает `0750`.

Проверка: `stat -c '%a %U:%G' /etc/notes/notes.env` должна напечатать `640 root:notes`. Если там `644 root:root`, в задаче потерялись `mode` и `group`.

> **Прикинь сам:** Зачем `mode: "0640"` писать в самой задаче `template`, если потом можно сделать `chmod`?
{: .predict}

Между созданием файла и `chmod` пароль какое-то время читают все, а ручной `chmod` не воспроизводится на новом сервере. Режим в задаче выставляется при создании файла.

Осторожно: права защищают файл на сервере, а `no_log` только вывод Ansible. Нужны оба.

> **Главное:** `0640` с владельцем `root` и группой `notes` пускает читать root и сервис; режим пишут в самой задаче, а не отдельным `chmod`.
{: .key}

### Коллекции и модуль community.docker

В ядре Ansible есть только базовые модули (`apt`, `copy`, `template`, `service`). Остальные ставятся пакетами, коллекциями (collections). Без них Compose пришлось бы запускать командой `docker compose up -d` и терять идемпотентность.

Коллекцию ставят на свой компьютер (управляющий узел), а не на сервер. Нам нужна `community.docker` и её модуль `docker_compose_v2`: он вызывает на сервере `docker compose` (плагин из пакета `docker-compose-plugin`) и сам решает, нужно ли что-то менять. Версию коллекции закрепляют в `requirements.yml`:

```yaml
collections:
  - name: community.docker
    version: "5.0.0"      # закреплено, чтобы у всех была одна версия
```

Ставят командой `ansible-galaxy collection install -r requirements.yml` (Galaxy это каталог ролей и коллекций). Полное имя модуля складывается из коллекции и модуля: `community.docker.docker_compose_v2`. Главные параметры: `project_src` (каталог с `compose.yml`), `env_files` (значения для `${...}`), `state: present` (как `up -d`), `pull: missing` (скачать образ, только если его нет).

> **Прикинь сам:** зачем закреплять версию коллекции, если и так всё работает?
{: .predict}

Иначе через полгода у коллеги и в CI окажутся разные версии модулей, и плейбук поведёт себя иначе.

Осторожно: если коллекцию не установить, будет `couldn't resolve module/action 'community.docker.docker_compose_v2'`.

> **Главное:** коллекция это пакет модулей, её ставят один раз на управляющий узел через `ansible-galaxy`; модуль `docker_compose_v2` сам решает, нужно ли менять стек.
{: .key}

В шаблоне Compose встретятся два вида подстановок, их нельзя путать.

### Два уровня подстановки: Jinja2 и Compose

В `compose.yml.j2` встречаются и `{{ notes_image }}`, и `${POSTGRES_PASSWORD}`. Выглядят похоже, но обрабатывают их разные программы в разное время.

1. На твоём компьютере Ansible обрабатывает шаблон `compose.yml.j2` шаблонизатором Jinja2 ([урок 7.5](05-ansible-playbooks.md)): всё в двойных фигурных скобках заменяется значениями переменных. Конструкция `${...}` для Jinja2 просто текст.
2. Готовый `compose.yml` копируется на ВМ.
3. На ВМ Compose читает файл и сам подставляет `${POSTGRES_PASSWORD}` из файла окружения, переданного через `env_files`.

Например, `image: {{ notes_image }}:{{ notes_tag }}` на первом шаге превращается в `image: ghcr.io/user/notes:0.4.1`. А строка `POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}` дойдёт до ВМ без изменений, поэтому пароля в `compose.yml` не будет.

> **Прикинь сам:** где подставится значение в двойных фигурных скобках, а где в `${...}`?
{: .predict}

Первое подставит Ansible на твоём компьютере, второе Compose на ВМ из файла окружения.

Осторожно: если подставить секрет через Jinja2 прямо в `compose.yml`, пароль попадёт в файл с правами `0644`. Секрет должен жить только в `.env` с правами `0640`.

> **Главное:** Jinja2 работает на твоём компьютере до отправки файла, `${...}` читает Compose на ВМ; секрет подставляют вторым способом, чтобы он не попал в читаемый всеми файл.
{: .key}

### Как проверять роль: lint, check, повторный запуск

Ошибка в роли размножается на все серверы, поэтому проверяют до боевого запуска.

От дешёвых проверок к дорогим:

1. `ansible-playbook site.yml --syntax-check`: проверка синтаксиса YAML и структуры без подключения к серверам;
2. `ansible-lint`: линтер (программа проверки стиля и плохих практик, [урок 7.5](05-ansible-playbooks.md));
3. `--list-tasks`: список задач и порядок, без выполнения;
4. `--check --diff`: «сухой прогон», показывающий, что изменилось бы; `--diff` добавляет построчное сравнение файлов;
5. боевой запуск на одной тестовой ВМ, затем второй запуск: при правильной роли `changed=0` (идемпотентность).

Для ролей, которыми пользуются многие, добавляют Molecule (поднимает временную ВМ или контейнер, выполняет роль и проверяет результат). Мы его не ставим.

> **Прикинь сам:** в шаблоне опечатка в имени переменной. Поймает ли её `--syntax-check`?
{: .predict}

Нет, синтаксис верный. Её найдёт `--check --diff`: задача `template` упадёт с `is undefined` ещё до изменений.

Осторожно: в `--check` модули `command` и `shell` пропускаются, и зависящие от них задачи могут вести себя иначе. Команде, которая только читает, ставят `check_mode: false`.

> **Главное:** проверки идут от дешёвых к дорогим: синтаксис, линтер, список задач, сухой прогон, один тестовый хост и повторный запуск с `changed=0`.
{: .key}

> **Проверь понимание:** второй запуск роли показывает `changed=2`, хотя на сервере ничего не меняли. Что это говорит о роли?

<details markdown="1">
<summary>Ответ</summary>

Роль неидемпотентна: две задачи каждый раз «меняют» состояние, например пишут файл с меняющимся содержимым (время, случайное значение) или используют `command` без `changed_when`. Нужно найти эти задачи по выводу (они помечены `changed`) и сделать их идемпотентными.

</details>

### Цикл loop и проверка готовности: retries и until

Иногда задачу надо выполнить для нескольких значений, а после запуска приложения дождаться, пока оно начнёт отвечать. Иначе плейбук скажет «готово», пока приложение ещё стартует.

`loop` выполняет задачу для каждого элемента списка, текущий доступен как `item`: так роль `notes` создаёт два каталога с разными правами. А `retries`, `delay` и `until` повторяют задачу: если условие `until` ложно, Ansible ждёт `delay` секунд и пробует снова. `retries` это число повторов после первой попытки. Условие так и не выполнилось: задача падает.

Проверяем `/readyz`, а не `/healthz`: `/healthz` отвечает 200, даже если БД недоступна, а `/readyz` только когда приложение видит базу ([урок 4.5](../04-docker/05-compose-postgres.md)).

Например, `retries: 10` и `delay: 3` дают приложению около 30 секунд на старт. Первая попытка сразу после запуска может получить «connection refused», Ansible напечатает `FAILED - RETRYING` и попробует снова.

> **Прикинь сам:** `retries: 3` и `delay: 2`, а приложение стартует 20 секунд. Что будет?
{: .predict}

Первая попытка и три повтора с паузами по 2 секунды: около шести секунд, и задача упадёт, хотя приложение потом запустится. Время берут с запасом.

Осторожно: `RETRYING` это не ошибка, ошибкой считается только итоговый `FAILED`.

> **Главное:** `loop` повторяет задачу для каждого элемента, а `retries`, `delay` и `until` дают приложению время стартовать.
{: .key}

### Идемпотентность роли: почему «повторный запуск» главный тест

Роль запускают много раз, поэтому повторный запуск не должен ничего менять (как это работает, было в [уроке 7.5](05-ansible-playbooks.md)). Например, задача «Архитектура dpkg» в роли `docker` только читает, и без `changed_when: false` она каждый раз `changed`.

> **Прикинь сам:** Второй запуск дал `changed=0`. Значит ли это, что приложение работает?
{: .predict}

Нет: сломанное приложение, которое так и осталось сломанным, тоже даёт `changed=0`. Поэтому смотрят и результат: `curl /readyz`.

> **Главное:** `changed=0` говорит «ничего не менялось», а не «всё настроено верно»: результат проверяют отдельно.
{: .key}

<details markdown="1">
<summary>Для любопытных: роли в работе (import_role, galaxy init, serial)</summary>

- `roles:` подключает роль при разборе файла. Если роль нужна по условию, пишут задачу `ansible.builtin.import_role` (статично, как `roles:`) или `ansible.builtin.include_role` (когда до неё дошла очередь, имя можно взять из переменной).
- Скелет новой роли создаёт `ansible-galaxy init имя_роли`.
- Когда серверов много, строка `serial: 1` в play берёт хосты по одному, и при сбое на первом остальные не трогаются.

</details>

### Сквозной разбор: что происходит при ansible-playbook site.yml

Ты в `~/notes/infra/ansible` и выполняешь `ansible-playbook site.yml`.

```mermaid
flowchart TD
    %% look file: A | bad: X1 X2 X3 | ok: G
    A["1-2. ansible.cfg и inventory.yml<br>SSH, vault_password_file, группа notes"]
    A --> C{"3. vault.yml расшифрован?"}
    C -->|"нет"| X1["Decryption failed<br>пароль vault; до ВМ дело не дошло"]
    C -->|"да"| D["4. SSH на ВМ<br>сбор фактов"]
    D --> E{"5a. Роль docker прошла?"}
    E -->|"нет"| X2["Проблема в Docker<br>роль notes не стартует"]
    E -->|"да"| F{"5b. Роль notes прошла?"}
    F -->|"нет"| X3["undefined variable<br>проверь group_vars и имя переменной"]
    F -->|"да"| G["6-7. Итог<br>handlers и PLAY RECAP"]
```

Ошибка на шаге 3 (`Decryption failed`) значит, что дело в пароле vault. Падение на шаге 5a это Docker, и роль `notes` даже не стартует. `undefined variable` на шаге 5b: проверь `group_vars` и имя переменной.
{% endraw %}

> **Прикинь сам:** На каком шаге упадёт запуск, если пароль vault неверен?
{: .predict}

На шаге 3, при расшифровке: `Decryption failed`. До ВМ дело не доходит.

> **Главное:** диагностика в Ansible сводится к вопросу, на каком шаге цепочки остановились: конфиг, инвентарь, vault, вход, роль docker или роль notes.
{: .key}

### Соответствие AWS

| Что в Ansible | Ближайшее в AWS |
|---|---|
| роль `docker` (настройка ОС) | AMI с Packer или EC2 Image Builder |
| `ansible-vault` | AWS Secrets Manager, SSM Parameter Store (для зашифрованных значений) |
| плейбук по SSH | SSM Run Command, State Manager |
| `site.yml` целиком | User Data + CloudFormation `cfn-init` |
| `--limit` на группу | Target по тегу в SSM |

(AMI это готовый образ ВМ; Packer это программа, которая собирает такие образы. Secrets Manager и SSM Parameter Store это сервисы AWS для хранения секретов и параметров.)

## Практика

Целевая машина: ВМ `notes-vm` из уроков 6.2 и 7.2 (или Multipass-ВМ Ubuntu 24.04). Inventory и `ansible.cfg` готовы с урока 7.4. Работаем в `~/notes/infra/ansible/`.

### Задание 1. Роль docker: apt-репозиторий Docker

**Цель:** установить Docker Engine и Compose-плагин из официального apt-репозитория, чтобы повторный запуск ничего не менял.

**Предскажи:** сколько задач покажут `changed` при втором запуске роли? Почему? 

<details markdown="1">
<summary>Ответ</summary>

Ноль. Модули `apt`, `get_url`, `deb822_repository` и `systemd_service` проверяют состояние и меняют его только при расхождении.

</details>

**Шаги:**

1. Создай каталоги роли:

   ```bash
   cd ~/notes/infra/ansible
   mkdir -p roles/docker/{tasks,defaults,handlers}
   ```

2. `roles/docker/defaults/main.yml`: версию репозитория и список пакетов выносим в значения по умолчанию:

{% raw %}
   ```yaml
   # Релиз Ubuntu для репозитория Docker (можно перебить, если у Docker нет нового)
   docker_apt_release: "{{ ansible_facts['distribution_release'] }}"
   # Пакеты, которые ставим из репозитория Docker
   docker_packages:
     - docker-ce
     - docker-ce-cli
     - containerd.io
     - docker-compose-plugin
   ```
{% endraw %}

3. Перенеси задачи из `playbooks/docker.yml` ([урок 7.5](05-ansible-playbooks.md)) в `roles/docker/tasks/main.yml`: только список `tasks`, без строк `name`, `hosts` и `become` самого play (они остаются в плейбуке). Отличия от того, что ты писал в 7.5, четыре:

{% raw %}
   ```yaml
   # 1. Новая первая задача: ca-certificates и curl раньше ставил base.yml, а в роли их ставим сами
   - name: Зависимости для apt по HTTPS
     ansible.builtin.apt:
       name: [ca-certificates, curl]
       state: present
       update_cache: true
       cache_valid_time: 3600

   # ... дальше как в docker.yml: каталог ключей, ключ, python3-debian ...

   # 2. Результат команды получает префикс роли: так имя не пересечётся с чужими переменными
   - name: Архитектура dpkg
     ansible.builtin.command: dpkg --print-architecture
     register: docker_arch
     changed_when: false
     check_mode: false

   # 3. Релиз и архитектура берутся из переменных роли
   - name: Репозиторий Docker
     ansible.builtin.deb822_repository:
       # name, types, uris, components, signed_by, state, enabled как в docker.yml
       suites: "{{ docker_apt_release }}"
       architectures: "{{ docker_arch.stdout }}"

   # 4. Список пакетов приходит из defaults
   - name: Docker Engine и Compose-плагин
     ansible.builtin.apt:
       name: "{{ docker_packages }}"
       state: present
       update_cache: true
     notify: Перезапустить docker
   ```
{% endraw %}

   Задача «Docker включён и запущен» остаётся как была, а `handlers` переезжают в отдельный файл (следующий шаг).

4. `roles/docker/handlers/main.yml`:

   ```yaml
   - name: Перезапустить docker
     ansible.builtin.systemd_service:
       name: docker
       state: restarted
   ```

5. Сохрани прежний `site.yml` из 7.5 и создай временный (он подключает только роль `docker`):

   ```bash
   cp site.yml ~/site.yml.7-5.bak
   ```

   ```yaml
   - name: Настройка сервера «Заметки»
     hosts: notes        # группа из inventory.yml урока 7.4
     become: true
     roles:
       - docker
   ```

   Файлы `playbooks/*.yml` из 7.5 теперь только справочные: `site.yml` их больше не подключает, а их работа переезжает в роли.

6. Запусти дважды:

   ```bash
   ansible-playbook site.yml
   ansible-playbook site.yml
   ```

**Что должно получиться:** в конце второго запуска:

```text
PLAY RECAP *********************************************************************
notes-vm                   : ok=9    changed=0    unreachable=0    failed=0    skipped=0    rescued=0    ignored=0
```

Число `ok` зависит от версии роли и модулей (у нас сбор фактов плюс восемь задач роли). Смотри на `changed` и `failed`: оба должны быть нулями. Вывод ориентировочный: эту роль на ВМ мы целиком не прогоняли.

**Разбор команд:**

- `mkdir -p roles/docker/{tasks,defaults,handlers}`: создаёт сразу три каталога; `-p` создаёт и родителя `roles/docker`, и не ругается, если каталог уже есть; `{a,b,c}` это раскрытие в оболочке, оно превращается в три пути.
- `cp site.yml ~/site.yml.7-5.bak`: копия старой точки входа из 7.5, чтобы было куда вернуться; кладём её вне репозитория, чтобы не попала в коммит.
- `ansible-playbook site.yml`: запускает плейбук; `site.yml` традиционное имя «главного» плейбука проекта.
- `ansible notes -a "docker compose version"`: одноразовая команда (ad-hoc, [урок 7.4](04-ansible-basics.md)) на хосты группы `notes`; `-a` передаёт аргументы модулю по умолчанию `command`.

> **ИИ:** структуру роли `docker` можно попросить набросать у нейросети, но имена параметров модулей `apt` и `get_url` сверяй с `ansible-doc`, а не с её памятью.
{: .ai}

**Как читать вывод:** при первом запуске в списке `TASK [docker : ...]` у большинства задач `changed`: система менялась. Строка `RUNNING HANDLER [docker : Перезапустить docker]` появляется один раз в конце, потому что пакеты ставились. При втором запуске всё `ok`, а handler не запускается вообще. Префикс `docker :` перед названием задачи показывает роль. Смотри в `PLAY RECAP` на `changed` и `failed`: остальное справочное. Если выводишь только хвост: `ansible-playbook site.yml | tail -n 3`.

Про `apt-key`: так называлась старая команда добавления ключа. Она объявлена устаревшей, потому что ключ становился доверенным для всех репозиториев сразу: подпись чужого репозитория тоже принималась. Параметр `signed_by` привязывает ключ к одному репозиторию.

Проверка на ВМ: `ansible notes -a "docker compose version"` печатает строку вида `Docker Compose version v5.x` (номер версии у тебя будет свой).

**Объясни себе:**

- Зачем `signed_by` и ключ в `/etc/apt/keyrings`, а не `apt-key`?
- Почему `distribution_release` берётся из фактов, а не пишется руками?
- Когда сработает handler и почему не при втором запуске?

**Типичные ошибки:**

- `E: The repository 'https://download.docker.com/linux/ubuntu <кодовое_имя> Release' does not have a Release file.`: у Docker нет каталога для кодового имени твоего релиза Ubuntu (бывает сразу после выхода нового релиза). Посмотри список на https://download.docker.com/linux/ubuntu/dists/ и временно укажи последний поддержанный LTS в переменной `docker_apt_release` вместо факта.
- `Task failed: Missing sudo password` (в старых версиях `FAILED! => {"msg": "Missing sudo password"}`): забыт `become: true` или на ВМ нет `NOPASSWD`. Проверь урок 7.4.
- `changed=1` на каждом запуске у задачи «Архитектура dpkg»: забыт `changed_when: false`. Команда только читает, но Ansible про это не знает. А без `check_mode: false` в сухом прогоне `docker_arch` останется пустым.
- `This module requires the python3-debian package`: задача с `python3-debian` стоит после репозитория или удалена. Модуль `deb822_repository` сам использует эту библиотеку на ВМ.

### Задание 2. Vault: зашифруй пароль БД

**Цель:** положить пароль БД в зашифрованный файл и убедиться, что в git он не читается.

**Предскажи:** что покажет `cat group_vars/all/vault.yml` после шифрования: пароль, часть пароля или что-то ещё?

<details markdown="1">
<summary>Ответ</summary>

Заголовок `$ANSIBLE_VAULT;1.1;AES256` и строки шестнадцатеричного текста. Пароля нет.

</details>

**Шаги:**

1. Сгенерируй пароль vault и пароль БД, ни один не печатай в терминал:

   ```bash
   mkdir -p ~/.notes-secrets && chmod 700 ~/.notes-secrets
   openssl rand -base64 24 > ~/.notes-secrets/ansible-vault-pass
   chmod 600 ~/.notes-secrets/ansible-vault-pass
   ```

2. В `ansible.cfg` в секцию `[defaults]` добавь строку:

   ```ini
   vault_password_file = ~/.notes-secrets/ansible-vault-pass
   ```

3. Создай открытый файл и шифруемый файл:

{% raw %}
   ```bash
   mkdir -p group_vars/all
   printf '# Секреты из vault.yml через префикс vault_\nnotes_db_password: "%s"\n' '{{ vault_notes_db_password }}' > group_vars/all/vars.yml
   printf 'vault_notes_db_password: "%s"\n' "$(openssl rand -hex 24)" > group_vars/all/vault.yml
   ansible-vault encrypt group_vars/all/vault.yml
   ```
{% endraw %}

4. Проверь, что видно снаружи и что внутри:

   ```bash
   head -n 2 group_vars/all/vault.yml
   ansible-vault view group_vars/all/vault.yml | sed 's/: ".*"/: "***"/'
   ```

**Что должно получиться:**

```text
$ANSIBLE_VAULT;1.1;AES256
36323431386533613538323261353762313331366335363330333462303836666436396264316531
vault_notes_db_password: "***"
```

**Объясни себе:**

- Зачем два файла, а не один зашифрованный `vars.yml`?
- Что будет с историей git, если ты потеряешь пароль vault?
- Почему пароль БД генерируется, а не придумывается?

**Разбор команд:**

- `openssl rand -hex 24`: берёт 24 случайных байта и печатает их шестнадцатеричными знаками (48 символов 0-9a-f). Так в пароле нет `/`, `+`, `=`, которые ломают разбор адреса `postgresql://...` в `DATABASE_URL`; это и есть пароль. Вывод уходит в файл через `>`, поэтому на экране его нет.
- `chmod 700` и `chmod 600`: права только для владельца (каталог и файл соответственно, [урок 1.3](../01-linux/03-users-permissions.md)).
- `ansible-vault encrypt файл`: заменяет содержимое файла зашифрованным (файл перезаписывается на месте). Пароль берёт из `vault_password_file`.
- `head -n 2`: первые две строки файла, этого хватает, чтобы увидеть заголовок.
- `ansible-vault view ... | sed 's/: ".*"/: "***"/'`: показывает расшифрованное содержимое и сразу замазывает значение звёздочками, чтобы пароль не попал в терминал и историю экрана.

**Как читать вывод:** первая строка `$ANSIBLE_VAULT;1.1;AES256` подтверждает, что файл зашифрован (если видишь `vault_notes_db_password: ...` открытым текстом, шифрование не сработало). Вторая строка шестнадцатеричный мусор: так и должно быть. Длина этой строки у тебя будет другой, это нормально.

**Типичные ошибки:**

- `[ERROR]: Attempting to decrypt but no vault secrets found.`: в `ansible.cfg` нет `vault_password_file` и не передан `--ask-vault-pass`. Добавь строку из шага 2.
- `[ERROR]: Decryption failed (no vault secrets were found that could decrypt).`: пароль в файле не тот, которым шифровали. Восстанови верный пароль или зашифруй файл заново.
- `Vault format unhexlify error: Odd-length string`: файл повреждён при правке вручную. Верни из git прежнюю версию.

### Задание 3. Роль notes: compose и .env из vault

Каркас роли и шаблоны возьми из примеров. Проследи путь значения от переменной, включая пароль из Vault, до готового файла на сервере и найди задачу, которая запускает Compose после изменения. Не нужно писать все файлы роли по памяти; нужно объяснить разделение задач, шаблонов и переменных и проверить результат повторным запуском.

**Цель:** роль кладёт на ВМ `compose.yml` и `.env` (читают только `root` и группа `notes`), затем поднимает стек.

**Предскажи:** какие права будут у `/etc/notes/notes.env` и кто сможет его прочитать на ВМ? Почему это важно в модуле `template`?

<details markdown="1">
<summary>Ответ</summary>

Владелец `root`, группа `notes`, режим `0640`. Читают `root` и участники `notes`. Режим задаётся в самой задаче, иначе пароль окажется на диске с umask по умолчанию (`0644`), доступный всем.

</details>

**Шаги:**

1. Каталоги и зависимость от роли `docker`:

   ```bash
   mkdir -p roles/notes/{tasks,defaults,vars,meta,templates}
   cat > roles/notes/meta/main.yml <<'YML'
   # Роль docker выполняется до notes автоматически
   dependencies:
     - role: docker
   YML
   ```

2. `roles/notes/defaults/main.yml`. Образы `0.4.1` и `0.4.2` из урока 6.3 это один и тот же код (`app.py` v4.1), берём `0.4.1`. Если в 5.7 этот номер был занят и ты взял другой, поставь его. Пакет с образом в GitHub Packages сделай публичным (иначе на ВМ потребуется `docker login ghcr.io`):

   ```yaml
   notes_tag: "0.4.1"                  # тег образа, latest не используем
   notes_image: "ghcr.io/CHANGE_ME/notes"   # замени CHANGE_ME на свой ник GitHub строчными буквами
   notes_dir: /opt/notes               # код и compose, владелец root
   notes_env_dir: /etc/notes           # конфиг, режим 640 root:notes
   ```

   `roles/notes/vars/main.yml`: то, что менять снаружи нельзя (порт зашит в образ):

   ```yaml
   notes_internal_port: 8080           # на этом порту приложение слушает внутри контейнера
   ```

3. `roles/notes/tasks/main.yml`:

{% raw %}
   ```yaml
   - name: Системная группа notes
     ansible.builtin.group:
       name: notes
       system: true

   - name: Каталоги проекта
     ansible.builtin.file:
       path: "{{ item.path }}"
       state: directory
       owner: root
       group: "{{ item.group }}"
       mode: "{{ item.mode }}"
     loop:
       - { path: "{{ notes_dir }}", group: root, mode: "0755" }
       - { path: "{{ notes_env_dir }}", group: notes, mode: "0750" }

   - name: Файл окружения с паролем БД
     ansible.builtin.template:
       src: notes.env.j2
       dest: "{{ notes_env_dir }}/notes.env"
       owner: root
       group: notes
       mode: "0640"
     no_log: true

   - name: compose.yml
     ansible.builtin.template:
       src: compose.yml.j2
       dest: "{{ notes_dir }}/compose.yml"
       owner: root
       group: root
       mode: "0644"

   - name: Стек запущен
     community.docker.docker_compose_v2:
       project_src: "{{ notes_dir }}"
       env_files:
         - "{{ notes_env_dir }}/notes.env"
       state: present
       pull: missing

   - name: Приложение отвечает на /readyz
     ansible.builtin.uri:
       url: http://127.0.0.1/readyz
       status_code: 200
     register: notes_health
     retries: 10
     delay: 3
     until: notes_health.status == 200
   ```
{% endraw %}

4. `roles/notes/templates/notes.env.j2`:

{% raw %}
   ```text
   STORE=postgres
   POSTGRES_PASSWORD={{ notes_db_password }}
   DATABASE_URL=postgresql://notes:{{ notes_db_password }}@db:5432/notes
   APP_VERSION={{ notes_tag }}
   ```
{% endraw %}

5. `roles/notes/templates/compose.yml.j2`:

{% raw %}
   ```yaml
   services:
     notes:
       image: {{ notes_image }}:{{ notes_tag }}
       ports:
         - "80:{{ notes_internal_port }}"      # TLS и nginx перед приложением: урок 6.3
       env_file: {{ notes_env_dir }}/notes.env
       restart: unless-stopped
       depends_on:
         db:
           condition: service_healthy
     db:
       image: postgres:18
       environment:
         POSTGRES_USER: notes
         POSTGRES_DB: notes
         POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
       volumes:
         - pgdata:/var/lib/postgresql
       healthcheck:
         test: ["CMD-SHELL", "pg_isready -U notes -d notes"]
         interval: 5s
         retries: 10
       restart: unless-stopped
   volumes:
     pgdata:
   ```
{% endraw %}

6. Обнови `site.yml`, оставив только роль `notes` (`docker` придёт по зависимости) и запусти. Что переехало из плейбуков 7.5: пакеты `ca-certificates` и `curl` ушли в роль `docker`, каталоги и шаблон окружения в роль `notes`, `playbooks/docker.yml` стал ролью `docker`. Что не переехало из `base.yml`: системный пользователь `notes` (теперь есть только группа, а приложение работает в контейнере) и пакет `jq`. Группа `notes` в `hosts` это группа из `inventory.yml` урока 7.4.

   ```bash
   cat > site.yml <<'YML'
   - name: Настройка сервера «Заметки»
     hosts: notes
     become: true
     roles:
       - notes
   YML
   ansible-galaxy collection install community.docker:==5.0.0
   ansible-playbook site.yml
   ```

**Что должно получиться:** запуск заканчивается `failed=0`, а на ВМ:

```text
$ ansible notes --become -a "stat -c '%a %U:%G' /etc/notes/notes.env"
notes-vm | CHANGED | rc=0 >>
640 root:notes
```

Проверка сайта: `curl -s http://<IP ВМ>/readyz` печатает `ready`. Повторный `ansible-playbook site.yml` даёт `changed=0`. На настроенной ВМ `--check --diff` покажет `changed=0`. На чистой ВМ сухой прогон отметит `changed` у задач, которые что-то поставили бы, а шаги, зависящие от них, могут упасть: это ограничение check-режима, а не ошибка роли (`--check` ничего не меняет на сервере, `--diff` показывает, что изменилось бы, по строкам). Задача с `dpkg` выполняется и в сухом прогоне благодаря `check_mode: false`.

**Разбор ключевого:**

- `dependencies` в `meta/main.yml`: Ansible выполнит роль `docker` перед `notes`, поэтому в `site.yml` достаточно одной роли.
- `loop` с `item.path`, `item.group`, `item.mode`: одна задача создаёт два каталога, подставляя значения из списка по очереди.
- `no_log: true`: Ansible не печатает параметры и результат задачи; вместо них в выводе `censored`.
- `retries: 10`, `delay: 3`, `until`: после первой попытки проверка повторяется ещё до десяти раз с паузой 3 секунды, пока `/readyz` не вернёт 200. Приложению нужно время на старт, а БД на `healthcheck`.
- `ansible-galaxy collection install community.docker:==5.0.0`: ставит коллекцию на твой компьютер, `==` закрепляет точную версию.

> **ИИ:** если стек не поднялся, отдай нейросети вывод `docker compose logs` без паролей и попроси указать первую строку с ошибкой: причину проверь сам на ВМ.
{: .ai}

**Как читать вывод:** при первом запуске в `PLAY RECAP` ищи `failed=0`. В списке задач `TASK [notes : Файл окружения с паролем БД]` покажет `changed` без параметров (из-за `no_log`). `TASK [notes : Стек запущен]` на первом запуске `changed` (скачиваются образы, это дольше остальных). `TASK [notes : Приложение отвечает на /readyz]` может показать `FAILED - RETRYING: ... (10 retries left)`: это нормальная пауза, пока приложение стартует, если потом идёт `ok`. Если все повторы закончились ошибкой, смотри логи контейнера на ВМ: `sudo docker compose -f /opt/notes/compose.yml logs`.

**Объясни себе:**

- Почему пароль не появился в выводе плейбука?
- Что произойдёт, если поменять только `notes_tag` и запустить снова?

**Типичные ошибки:**

- `[ERROR]: Task failed: 'notes_db_password' is undefined` (строка `fatal:` скрыта: у задачи `no_log: true`): не подхватился `group_vars/all/vars.yml`. Каталог `group_vars` должен лежать рядом с inventory или плейбуком.
- `[ERROR]: couldn't resolve module/action 'community.docker.docker_compose_v2'. ...`: не установлена коллекция. Выполни `ansible-galaxy collection install community.docker:==5.0.0`.
- `manifest unknown` (полностью `manifest for ghcr.io/<ник>/notes:0.4.1 not found: manifest unknown`): образа с таким именем или тегом нет в реестре. Проверь `notes_image` (ник строчными буквами, не осталось ли `CHANGE_ME`) и `notes_tag`.
- `unauthorized` при скачивании образа: пакет в GitHub Packages приватный. Сделай его публичным либо выполни на ВМ `docker login ghcr.io`.

### Задание 4. Шаг проекта: «Заметки» одним запуском на чистой ВМ

**Цель:** зафиксировать роли в репозитории и проверить полный цикл на чистой ВМ.

**Шаги:**

1. Добавь `requirements.yml`:

   ```yaml
   collections:
     - name: community.docker
       version: "5.0.0"
   ```

2. Закоммить и запусти на свежей ВМ (пересоздай её или удали контейнеры и `/opt/notes`):

   ```bash
   cd ~/notes
   git add infra/ansible
   git commit -m "feat(infra): роли docker и notes, vault для пароля БД"
   cd infra/ansible
   ansible-galaxy collection install -r requirements.yml
   time ansible-playbook site.yml
   ```

3. Проверь снаружи и повторно:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' http://<IP ВМ>/readyz
   ansible-playbook site.yml | tail -n 3
   ```

**Что должно получиться:**

```text
200
PLAY RECAP *********************************************************************
notes-vm                   : ok=15   changed=0    unreachable=0    failed=0    skipped=0    rescued=0    ignored=0
```

Число `ok` зависит от версий роли и модулей (у нас около 15). Смотри на `changed` и `failed`: оба должны быть нулями, а не на точное `ok`. Вывод ориентировочный: стек Compose на чистой ВМ в этой версии урока не прогонялся, поэтому `640 root:notes`, `200` и число `ok` сверяй со своим запуском. Команда `time` в шаге 2 печатает, сколько заняло выполнение: на чистой ВМ несколько минут (установка Docker, скачивание образов), на второй запуск секунды.

**Как читать вывод:** `200` это код ответа `/readyz` (`-o /dev/null` выбрасывает тело, `-s` убирает индикатор, `-w '%{http_code}\n'` печатает только код). Повторный запуск не должен ничего менять: если `changed` не ноль, смотри, какие задачи помечены жёлтым.

Роли и плейбук лежат в твоём репозитории `~/notes/infra/ansible`.

**Объясни себе:**

- Что осталось долгом: где хранится пароль vault и что будет при смене ноутбука?

**Типичные ошибки:**

- `UNREACHABLE! => {"msg": "Failed to connect to the host via ssh: ... Permission denied (publickey)."}`: у ВМ пересоздан ключ или сменился IP. Обнови `inventory.yml` (урок 7.4).
- `Could not find or access 'notes.env.j2'`: шаблон лежит не в `roles/notes/templates/`.

## Сломай и почини

Запусти скрипт из клона курса и не читай его: `bash <клон-курса>/devops/project/notes/break/7.6/break.sh 1` (или `2`, `3`). Он вносит одну поломку в `~/notes/infra/ansible`; вернуть всё как было: `bash <клон-курса>/devops/project/notes/break/7.6/break.sh fix`.

### Симптом

После запуска `ansible-playbook site.yml` падает или показывает не то, что ты ждёшь. Одна из картин: ошибка про vault («Decryption failed»), «is undefined» в задаче шаблона, или тихо подменённое значение (в `--check --diff` другой тег образа, ошибки нет).

### Гипотезы

- Файл vault зашифрован другим паролем или в `ansible.cfg` указан не тот файл пароля.
- В шаблоне опечатка в имени переменной либо переменная не объявлена.
- Переменную перекрыло значение с более высоким приоритетом (например, `roles/notes/vars/main.yml`).
- Дополнительно: потеряна зависимость `docker` в `meta/main.yml`, и Compose идёт раньше установки Docker.

### Проверки

{% raw %}
```bash
ansible-playbook site.yml --syntax-check
ansible-playbook site.yml --list-tasks
ansible-vault view group_vars/all/vault.yml >/dev/null && echo vault-ok
ansible -m debug -a "msg={{ notes_db_password | length }}" notes
grep -rn "dependencies" roles/notes/meta/main.yml
```
{% endraw %}

Порядок в `--list-tasks` показывает, идёт ли `docker` до `notes`. Вывод `vault-ok` подтверждает пароль. Число вместо ошибки `is undefined` значит, что переменная пришла из `group_vars`; значение пароля в терминал не печатаем, смотрим только длину.

### Исправление

<details markdown="1">
<summary>Разбор всех сценариев</summary>

1. Неверный пароль vault: проверь `vault_password_file` в `ansible.cfg` и файл `~/.notes-secrets/ansible-vault-pass`. Если пароль потерян, файл `vault.yml` пересоздают заново и шифруют новым паролем, а пароль БД меняют в работающей базе (порядок в разделе про Vault).
2. Шаблон Jinja2 без переменной: найди имя в ошибке `'xxx' is undefined`, сверь с `defaults/main.yml` и `group_vars`. Обычно опечатка в шаблоне или пропавшая строка в `vars.yml`.
3. Переменная перекрыта: ошибки нет, а `ansible-playbook site.yml --check --diff` показывает тег `0.0.1` вместо `0.4.1`. Ищи `notes_tag` по приоритету переменных и убери лишнюю строку `notes_tag` из `roles/notes/vars/main.yml` (остальное в файле оставь).
4. Дополнительно, если Compose падает раньше установки Docker: в `meta/main.yml` роли `notes` допиши `dependencies: [{role: docker}]` либо переставь роли в `site.yml`.

Профилактика: `ansible-lint`, `--syntax-check` и `--check --diff` перед каждым прогоном.

</details>

## ИИ в помощь

Нейросеть помогает собрать структуру роли и объяснить приоритет переменных, но не знает твой проект и охотно придумывает несуществующие параметры модулей. Общие правила работы с ней: [ИИ-помощник](../../load-tester/ai.md).

**Задача:** превратить длинный плейбук в роль.

```text
Вот мой плейбук на 80 строк: <вставь без паролей>. Разбей его на роль: покажи дерево каталогов и содержимое tasks/main.yml, defaults/main.yml и handlers/main.yml. Значения, которые пользователь захочет менять, положи в defaults.
```
{: .wrap}

**Проверь ответ:** запусти `ansible-playbook site.yml --syntax-check` и `--list-tasks`, потом повтори запуск и убедись в `changed=0`. Типичная ошибка: она кладёт всё в `vars/`, и значения не удаётся перебить.

**Задача:** понять, какое значение переменной победит.

```text
Переменная notes_tag задана в defaults роли, в group_vars/all и в host_vars хоста, а запуск идёт с -e. Вот мои файлы: <вставь>. Расположи источники от слабого к сильному и скажи, какое значение применится.
```
{: .wrap}

**Проверь ответ:** сверь с порядком из раздела про приоритет, а потом спроси у Ansible: задача `debug` с `var: notes_tag` внутри плейбука. Типичная ошибка: нейросеть считает, что ближе к файлу с задачей значит сильнее.

**Задача:** проверить, нет ли секретов на виду.

```text
Вот структура моего каталога ansible и содержимое group_vars без значений паролей: <вставь>. Покажи места, где секрет может оказаться в git или в логе, и как это закрыть через vault и no_log.
```
{: .wrap}

**Проверь ответ:** убедись, что пароль vault не в репозитории, а у задачи с паролем стоит `no_log: true`. Типичная ошибка: она путает `ansible-vault` и HashiCorp Vault из темы 9.

## Словарик урока

| Термин | Простыми словами |
|---|---|
| роль (role) | Папка с заданной структурой для одного дела (Docker, приложение): задачи, шаблоны, значения по умолчанию. |
| `tasks/main.yml` | Точка входа роли: задачи выполняются сверху вниз. |
| `defaults/main.yml` | Значения по умолчанию роли; самый слабый приоритет, перебиваются чем угодно. |
| `vars/main.yml` | Жёсткие значения роли с высоким приоритетом. |
| `templates/` | Шаблоны `.j2` роли, модуль `template` берёт их отсюда. |
| `files/` | Статичные файлы роли, модуль `copy` берёт их отсюда. |
| `meta/main.yml` | Метаданные роли и её зависимости. |
| зависимость роли (`dependencies`) | Роль, которая выполнится автоматически до текущей. |
| `group_vars/` | Переменные для группы серверов; `group_vars/all/` для всех. |
| `host_vars/` | Переменные для одного сервера. |
| приоритет переменных | Порядок: defaults роли, group_vars, host_vars, vars плейбука, vars роли, `-e`; сильнее тот, что правее. |
| `-e` (extra vars) | Значение переменной прямо в команде; побеждает всё. |
| `debug` | Модуль, который печатает переменную или сообщение; способ увидеть итоговое значение. |
| `ansible-vault` | Встроенное шифрование файлов Ansible; пароль хранится вне git. |
| `vault_password_file` | Настройка `ansible.cfg`: путь к файлу с паролем vault. |
| `encrypt_string` | Команда vault: зашифровать одну строку для вставки в YAML. |
| `rekey` | Команда vault: сменить пароль шифрования. |
| префикс `vault_` | Соглашение: секрет лежит в `vault.yml` под именем `vault_...`, открытый `vars.yml` ссылается на него. |
| `no_log` | Параметр задачи: не печатать её параметры и результат в вывод (секрет не попадёт в лог). |
| коллекция (collection) | Пакет дополнительных модулей, ставится на управляющий узел. |
| `ansible-galaxy` | Инструмент установки ролей и коллекций. |
| `requirements.yml` | Список коллекций с закреплёнными версиями. |
| `community.docker.docker_compose_v2` | Модуль, который поднимает стек Compose идемпотентно. |
| `deb822_repository` | Модуль подключения apt-репозитория в современном формате (`.sources`). |
| `python3-debian` | Библиотека на целевой ВМ, нужная модулю `deb822_repository`. |
| Jinja2 (подстановка) | Замена {% raw %}`{{ ... }}`{% endraw %} в шаблоне значениями; выполняет Ansible на твоём компьютере. |
| `--syntax-check` | Проверка структуры плейбука без подключения к серверам. |
| `--list-tasks` | Печатает список задач в порядке выполнения, ничего не запуская. |
| `--check --diff` | Сухой прогон: что изменилось бы, по строкам. |
| Molecule | Инструмент автотестов ролей на временной ВМ или контейнере. |
| `import_role` / `include_role` | Подключить роль задачей: `import_role` разворачивается при разборе плейбука, `include_role` во время выполнения. |
| `ansible-galaxy init` | Создаёт скелет новой роли с нужными каталогами. |
| `--vault-id` | Метка у vault-пароля, чтобы в одном проекте работали несколько паролей. |
| `serial` | Параметр play: выполнять на серверах пачками, а не на всех сразу (см. «Для любопытных» в конце теории). |
| `healthcheck` | Проверка состояния контейнера: команда, которую Docker запускает по расписанию. |
| `/healthz`, `/readyz` | Адреса приложения: `/healthz` отвечает 200, если процесс жив (базу не проверяет), `/readyz` отвечает 200, только когда приложение готово работать, в том числе видит БД. |
| FQCN | Полное имя модуля вместе с коллекцией, например `ansible.builtin.apt`. |

## Вопросы с собеседований

Раздел для повторения: ответь вслух, потом открой ответ. Короткие вопросы с пометкой `[на скорость]` тренируй на время: ответ за 30 секунд.

{% include interview.html %}

## Проверено на версиях

- ansible-core 2.21.4 (как в уроках 7.4 и 7.5)
- community.docker: 5.0.0 (закреплена в `requirements.yml`)
- Docker Engine и Compose-плагин: из apt-репозитория Docker, версия не закреплена, проверь актуальную версию на странице проекта
- PostgreSQL: 18
- «Заметки»: образ 0.4.1
- Ubuntu на ВМ: 26.04 LTS или 24.04 LTS
- Роли целиком (`site.yml` на чистой ВМ, vault, запуск стека Compose) в этой версии урока на ВМ не запускались; синтаксис задач проверен `ansible-playbook --syntax-check` на ansible-core 2.21.4. Числа `ok` в `PLAY RECAP` примерные: смотри на `changed` и `failed`.

## Итог урока: ты умеешь

- [ ] умею выделить настройку в роль (`tasks`, `handlers`, `templates`, `defaults`)
- [ ] умею закрепить порядок ролей через `meta/main.yml`
- [ ] умею шифровать секреты `ansible-vault` и хранить пароль vault вне репозитория
- [ ] умею отрисовать `.env` с правами 640 из vault и не показать пароль в логе
- [ ] умею поднять стек Compose модулем `community.docker.docker_compose_v2`
- [ ] умею смотреть приоритет переменных через `debug`
- [ ] умею проверить плейбук `--check --diff`, `ansible-lint` и повторным запуском

**Дальше:** [Урок 7.7: Terraform + Ansible: конвейер с нуля, drift](07-terraform-ansible-drift.md)
