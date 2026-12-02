# Discord Manager Bot

저장소 이름은 `discord-manager-bot`입니다. 개발자 포털의 애플리케이션 이름과 봇 표시 이름은 **Discord Manager Bot**으로 맞춥니다.

디스코드 서버의 텍스트 채널을 지켜보다가, 메시지 내용에 따라 정해 둔 채널로 다시 올리고 원본은 지우는 봇입니다. 사진, 영상, 링크, 그 밖의 파일, 평문을 각각 다른 채널로 보낼 수 있습니다.

작성자 이름과 아바타는 대상 채널의 웹훅으로 따라갑니다. 웹훅을 만들 수 없으면 봇이 임베드로 대신 올립니다. 재게시 메시지에는 출처 채널로 가는 점프 링크가 붙습니다.

## 메시지 분류

봇은 다른 봇, 자신이 웹훅으로 다시 올린 메시지, 그 밖의 웹훅, 시스템 메시지, DM, 스레드, 포럼 게시글, 음성 채널 채팅을 무시합니다. 그래서 옮긴 메시지가 다시 옮겨지지 않습니다. 대상 채널에 사람이 직접 올린 메시지도 무시합니다.

`SOURCE_CHANNELS`가 비어 있으면 `📁 정리` 카테고리와 대상 채널을 뺀 길드 텍스트 채널과 공지 채널을 모두 봅니다. ID를 적으면 그 채널만 봅니다.

한 메시지는 아래 순서로 나뉩니다.

1. 첨부 파일은 파일마다 이미지, 영상, 그 밖의 파일로 나눕니다. MIME 타입을 먼저 보고, `application/octet-stream`처럼 타입이 일반적이면 확장자를 봅니다. 음성 파일은 그 밖의 파일입니다.
2. 첨부가 있으면 종류별로 메시지를 나눠 보냅니다. 본문은 한 번만 붙입니다. 우선순위는 **영상 > 이미지 > 파일 > 링크 > 평문**이고, 실제로 전송되는 것 중 가장 높은 쪽에만 본문이 갑니다. 나머지에는 첨부 파일과 출처 표시만 갑니다. 본문에 URL이 있어도 링크 채널로 한 번 더 보내지 않습니다.
3. 첨부가 없으면 한 종류만 고릅니다.
   - 임베드가 `gifv`(Tenor, Giphy)이면 영상입니다.
   - 본문 주소가 모두 이미지 파일이면 이미지입니다. `.png` 같은 주소는 임베드가 없어도 이미지로 보냅니다.
   - 본문 주소가 영상 파일이거나 이미지 파일과 영상 파일뿐이면 영상입니다.
   - 페이지 주소가 하나라도 있으면 링크입니다. YouTube는 임베드 타입이 `video`여도 링크입니다. 페이지 주소와 파일 주소가 함께 있으면 링크 채널로 보내고 본문 전체를 유지합니다.
   - 주소가 없고 `image` 임베드이거나 직접 영상 파일 임베드이면 그 종류로 보냅니다. 이미지 주소는 본문을 그대로 다시 올려 디스코드가 미리보기를 만들게 합니다.
4. URL도 첨부도 없으면 평문입니다. 스티커만 있는 메시지, 답장만 있는 메시지, `http`가 없는 `www.` 주소도 평문입니다.

평문(메모)은 기본적으로 `텍스트` 채널로 옮깁니다. `ROUTE_PLAIN_TEXT=false`이면 그 자리에 둡니다.

필요한 대상 채널이 하나라도 없으면 그 메시지는 통째로 남겨 둡니다. 예를 들어 사진과 PDF가 같이 있는데 파일 채널이 없으면 사진도 옮기지 않고 원본도 남깁니다. 평문 라우팅이 꺼져 있으면 평문은 필요한 대상이 아닙니다. 사진과 글이 같이 있으면 글은 사진 쪽 본문으로 가고, 기본 설정에서는 원본을 지웁니다.

전송은 모두 성공한 뒤에만 원본을 지웁니다. `DELETE_ORIGINAL=false`이면 복사만 하고 원본을 남깁니다. 중간에 실패하면 방금 올린 재게시 메시지를 지우고 원본은 남깁니다. 첨부가 10개를 넘으면 10개씩 나눠 보내고, 본문은 첫 메시지에만 붙입니다.

버튼, 스티커, 답장 관계는 옮기지 않습니다. 사용자 멘션은 웹훅 재게시에서 다시 알림이 갈 수 있습니다. `@everyone`과 `@here`는 다시 알리지 않습니다.

페이지 주소만 있는 메시지는 디스코드가 임베드를 붙일 시간을 두고 `EMBED_WAIT_MS`(기본 1500) 뒤에 한 번 더 읽습니다. Tenor처럼 주소만 보면 링크인 메시지를 `gifv`로 구분할 때 이 대기가 쓰입니다. 확장자로 이미지와 영상이 이미 정해진 주소는 기다리지 않습니다.

## 디스코드 애플리케이션

1. [Discord Developer Portal](https://discord.com/developers/applications)에서 애플리케이션을 만듭니다. 애플리케이션 이름과 봇 사용자 이름은 **Discord Manager Bot**으로 저장합니다.
2. **Bot**에서 토큰을 발급합니다. 이 값이 `DISCORD_TOKEN`입니다. 토큰은 채팅, 커밋, 로그에 남기지 않습니다.
3. **Bot → Privileged Gateway Intents**에서 **Message Content Intent**를 켭니다. 이 인텐트는 특권 인텐트라 포털에서 직접 켜야 합니다.

| 인텐트 | 포털에서 켤지 | 쓰임 |
| --- | --- | --- |
| Guilds | 기본으로 사용합니다. 특권 인텐트가 아닙니다. | 서버와 채널 정보를 받습니다. |
| Guild Messages | 기본으로 사용합니다. 특권 인텐트가 아닙니다. | 새 메시지 이벤트를 받습니다. |
| Message Content | 반드시 켭니다. | 본문, 임베드, 첨부 파일을 읽습니다. 꺼져 있으면 이 필드가 비어서 분류할 수 없습니다. |

서버 멤버 인텐트와 프레전스 인텐트는 쓰지 않습니다. 메시지를 쓴 사람의 서버 별명은 메시지 페이로드에 들어 있는 멤버 정보로 표시합니다.

4. **OAuth2 → URL Generator**에서 scope는 `bot`만 고르고, 권한은 **관리자**를 켭니다. 아래 표는 그 권한으로 봇이 하는 일입니다.

| 권한 | 쓰임 |
| --- | --- |
| 채널 보기 (View Channels) | 출처 채널과 대상 채널을 봅니다. |
| 메시지 보내기 (Send Messages) | 웹훅을 못 만들 때 임베드로 대신 보냅니다. |
| 메시지 관리 (Manage Messages) | 출처 채널에서 원본 메시지를 지웁니다. |
| 링크 임베드 (Embed Links) | 임베드 폴백과 링크 미리보기에 필요합니다. |
| 파일 첨부 (Attach Files) | 첨부 파일을 대상 채널에 다시 올립니다. |
| 메시지 기록 보기 (Read Message History) | 임베드가 붙은 뒤 메시지를 다시 읽습니다. |
| 웹후크 관리 (Manage Webhooks) | 작성자 이름과 아바타로 재게시할 웹훅을 만들고 사용합니다. |

초대할 때는 **관리자(Administrator)** 권한을 줍니다. 봇이 카테고리와 채널을 만들고, 원본 메시지를 지우고, 웹훅으로 다시 올립니다. 애플리케이션 ID를 넣어 초대할 수 있습니다.

```text
https://discord.com/oauth2/authorize?client_id=애플리케이션ID&permissions=8&scope=bot
```

위 표의 개별 권한은 관리자 권한에 포함됩니다. 채널별 권한 덮어쓰기로 봇을 막으면 그 채널은 처리하지 못합니다.

5. 봇을 서버에 초대하면, 시작할 때와 새 서버에 들어올 때 봇이 채널을 직접 만듭니다. 카테고리 이름은 `📁 정리`이고, 그 안에 `이미지`, `영상`, `링크`, `파일`, `텍스트` 채널을 둡니다. `ROUTE_PLAIN_TEXT=false`이면 `텍스트` 채널은 만들지 않습니다. 이미 저장된 서버에 `텍스트` ID가 없으면 다음 시작 때 그 채널만 추가합니다. 재시작할 때는 `channels.json`에 저장된 ID를 먼저 찾고, 없으면 같은 이름의 채널을 다시 쓰고, 그것도 없으면 새로 만듭니다. 그래서 같은 채널이 두 개 생기지 않습니다.

대상 채널마다 `Manager Bot`이라는 웹훅을 하나 만들어 재사용합니다. 디스코드는 웹훅 이름에 discord라는 단어를 받지 않아서, 봇 표시 이름과 웹훅 이름을 같게 두지 않습니다. 채널 설정에 이 웹훅이 보여도 지우지 않아도 됩니다. 지워도 다음 메시지에서 다시 만듭니다. 멤버에게 보이는 작성자 이름은 웹훅 이름이 아니라 원래 메시지를 쓴 사람의 이름입니다.

`SOURCE_CHANNELS`가 비어 있으면 `📁 정리` 카테고리 안 채널과 대상 채널을 뺀 모든 텍스트/공지 채널을 봅니다.

## 설정

환경 변수가 기본입니다. `CONFIG_PATH`에 JSON 파일을 지정하면 그 값을 먼저 읽고, 비어 있지 않은 환경 변수가 파일 값을 덮어씁니다. 토큰은 환경 변수 `DISCORD_TOKEN`으로만 읽습니다. JSON에 `token`을 넣어도 무시하고 경고만 남깁니다.

```bash
cp .env.example .env
# .env를 채웁니다. 이 파일은 git에 올리지 않습니다.
```

예시는 `.env.example`과 `config.example.json`에 있습니다.

| 이름 | 필수 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | 예 | | 봇 토큰. 이것만 있으면 동작합니다. |
| `DISCORD_GUILD_ID` | 아니오 | 모든 서버 | 비우면 봇이 들어간 모든 서버를 정리합니다. 쉼표로 여러 서버를 적을 수 있습니다. |
| `CHANNEL_IMAGE` | 아니오 | `📁 정리` / `이미지` | 적으면 그 채널 ID로 고정합니다. |
| `CHANNEL_VIDEO` | 아니오 | `📁 정리` / `영상` | 적으면 그 채널 ID로 고정합니다. |
| `CHANNEL_LINK` | 아니오 | `📁 정리` / `링크` | 적으면 그 채널 ID로 고정합니다. |
| `CHANNEL_FILE` | 아니오 | `📁 정리` / `파일` | 적으면 그 채널 ID로 고정합니다. |
| `CHANNEL_TEXT` | 아니오 | `📁 정리` / `텍스트` | 적으면 그 채널 ID로 고정합니다. `ROUTE_PLAIN_TEXT=false`이면 쓰지 않습니다. |
| `SOURCE_CHANNELS` | 아니오 | 정리 카테고리를 뺀 모든 텍스트/공지 채널 | 쉼표, 공백, 줄바꿈으로 구분합니다. |
| `DELETE_ORIGINAL` | 아니오 | `true` | `true`이면 필요한 전송이 모두 성공했을 때 원본을 지웁니다. |
| `ROUTE_PLAIN_TEXT` | 아니오 | `true` | 평문을 `텍스트` 채널로 옮기고, 채널이 없으면 만듭니다. `false`이면 평문은 원래 채널에 둡니다. |
| `EMBED_WAIT_MS` | 아니오 | `1500` | URL 메시지의 임베드를 기다리는 시간(밀리초). `0`이면 기다리지 않습니다. 최대 `10000`. |
| `LOG_LEVEL` | 아니오 | `info` | `debug`, `info`, `warn`, `error` |
| `DATA_DIR` | 아니오 | 로컬은 `./data`, Docker는 `/data` | `channels.json`을 저장하는 디렉터리입니다. |
| `CONFIG_PATH` | 아니오 | | JSON 설정 파일 경로. 배포 스크립트는 이 값을 넘기지 않습니다. |
| `SERVER_ENV_FILE` | 아니오 | | 홈서버 러너에만 두는 경로. 아래 배포 순서를 봅니다. GitHub 시크릿이 아닙니다. |

참/거짓은 `true`/`false`, `yes`/`no`, `1`/`0`, `on`/`off`를 받습니다. 채널 ID와 서버 ID를 적을 때는 17자리에서 20자리 숫자여야 합니다. 비어 있는 값은 자동 설정으로 남습니다.

출처 목록에 대상 채널을 넣으면 그 채널은 대상이라서 감시하지 않습니다. 시작할 때 경고 로그를 남깁니다.

## 로컬 실행

Node.js 22가 필요합니다.

```bash
npm ci
npm test
npm run lint
npm run build
npm start
```

## Docker

Docker Engine과 Compose v2가 있으면 저장소 루트에서 실행합니다. `.env`에는 `DISCORD_TOKEN`만 있어도 됩니다. 채널 ID는 이름 있는 볼륨 `manager-data`의 `/data/channels.json`에 저장됩니다.

```bash
docker compose -p discord-manager-bot up -d --build
docker logs -f discord-manager-bot
```

컨테이너 이름은 `discord-manager-bot`입니다. `restart: unless-stopped`라서 프로세스가 죽거나 도커가 다시 켜지면 봇도 다시 올라옵니다. 이미지 안에서는 tini가 PID 1이고, 봇은 `SIGTERM`과 `SIGINT`에서 디스코드 연결을 닫은 뒤 종료합니다. Compose의 `stop_grace_period`는 20초입니다.

```bash
docker restart discord-manager-bot
```

로그는 json-file 드라이버로 남고, 파일 하나당 10MB, 최대 5개까지 보관합니다.

## 테스트

```bash
npm test
```

단위 테스트는 분류, 라우팅 계획, 출처 문구와 웹훅 이름, 설정 해석, 전송 실패 시 재게시 삭제, 워크플로 YAML을 확인합니다. 디스코드에 접속하지 않습니다.

## CI

`.github/workflows/ci.yml`의 워크플로 이름은 `CI`입니다. `push`와 `pull_request`마다 GitHub 호스트 러너 `ubuntu-latest`에서 `npm ci`, `npm run lint`, `npm test`, `npm run typecheck`, `npm run build`를 실행합니다.

## 홈서버 준비와 배포

CD는 `.github/workflows/cd.yml`입니다. `main`에 대한 `push`로 돈 `CI`가 성공한 뒤에만 `deploy` 잡이 실행됩니다. 이 잡의 러너 라벨은 `self-hosted` 하나입니다.

```yaml
runs-on: [self-hosted]
```

기본 라벨에 `self-hosted`가 있는 Linux 러너가 잡을 집습니다. 저장소에 self-hosted 러너가 여러 대이면 그 라벨을 가진 러너 중 한 대가 실행합니다. pull request만으로는 배포하지 않습니다. `main`에 머지되는 코드가 홈서버에서 빌드되므로, 머지 전에 PR의 CI 결과를 확인합니다.

배포 잡이 하는 일은 다음입니다.

1. CI가 성공한 커밋(`workflow_run.head_sha`)을 체크아웃합니다.
2. 환경 파일을 고릅니다.
   - 러너에 `SERVER_ENV_FILE`이 있으면 그 파일을 씁니다. 변수가 있는데 파일이 없으면 배포가 실패합니다.
   - 없고 `/opt/discord-manager-bot/.env`가 있으면 그 파일을 씁니다.
   - 둘 다 없으면 아래 GitHub Actions 시크릿으로 워크스페이스 `.env`를 만듭니다.
   - 서버 파일을 쓰는 경우 시크릿 값으로 빈 칸을 채우지 않습니다. 컨테이너에는 그 파일만 들어갑니다.
3. `docker compose -p discord-manager-bot up -d --build --force-recreate --remove-orphans`로 이미지를 빌드하고 컨테이너를 다시 만듭니다.
4. `docker compose -p discord-manager-bot ps`로 상태를 출력합니다.
5. 쓰이지 않는 dangling 이미지를 `docker image prune -f`로 지웁니다.
6. GitHub Actions 안에서는 워크스페이스에 복사한 `.env`를 지웁니다. `/opt/discord-manager-bot/.env`는 지우지 않습니다.

### 1. Docker 설치

홈서버는 바깥으로 `discord.com`, `gateway.discord.gg`, `cdn.discordapp.com`, `media.discordapp.net`에 HTTPS로 나갈 수 있어야 합니다.

Debian 또는 Ubuntu 예입니다. 다른 배포판이면 Docker Engine과 Compose 플러그인을 설치한 뒤 `docker compose version`이 되면 됩니다.

```bash
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2
sudo systemctl enable --now docker
```

### 2. self-hosted 러너 등록

러너 설치 명령의 버전과 등록 토큰은 GitHub 화면에 나온 것을 그대로 씁니다. 토큰은 오래가지 않습니다.

1. 저장소 **Settings → Actions → Runners → New self-hosted runner**를 엽니다.
2. **Linux**와 서버 아키텍처(x64 또는 ARM64)를 고릅니다.
3. 화면에 나온 다운로드, `./config.sh --url https://github.com/kimjaeyun124/discord-manager-bot --token <등록토큰>` 명령을 홈서버에서 실행합니다.
4. 라벨은 기본값을 유지합니다. 기본 라벨에는 `self-hosted`가 들어 있습니다. 이 라벨을 빼면 CD 잡이 러너를 찾지 못합니다. `Linux`나 `X64` 같은 추가 라벨은 있어도 됩니다. 워크플로는 `self-hosted`만 요구합니다.
5. 재부팅 뒤에도 러너가 떠 있도록 서비스로 설치합니다.

```bash
./svc.sh install
./svc.sh start
```

`./svc.sh install`은 현재 사용자로 서비스를 등록합니다. 그 사용자가 Docker 소켓을 쓸 수 있어야 합니다.

```bash
sudo usermod -aG docker "$USER"
```

그룹 변경은 기존 프로세스에 바로 적용되지 않습니다. 다시 로그인한 뒤 러너 서비스를 재시작합니다.

```bash
./svc.sh stop
./svc.sh start
```

GitHub 러너 목록에서 상태가 Idle이고 라벨에 `self-hosted`가 보이면 등록이 된 것입니다.

이 저장소는 private입니다. self-hosted 러너는 이 private 저장소에만 둡니다. 저장소를 public으로 바꾸기 전에 러너를 제거해야 합니다. public 저장소의 워크플로는 홈서버에서 코드를 실행할 수 있습니다.

### 3. 서버 env 파일 또는 GitHub 시크릿

권장하는 방법은 토큰을 GitHub에 올리지 않고 홈서버 파일로만 두는 것입니다.

```bash
sudo mkdir -p /opt/discord-manager-bot
sudo cp .env.example /opt/discord-manager-bot/.env
sudo chown "$USER":"$USER" /opt/discord-manager-bot/.env
chmod 600 /opt/discord-manager-bot/.env
```

`$USER`는 러너 서비스를 돌리는 계정입니다. 그 계정이 파일을 읽을 수 있어야 합니다. 파일에는 `DISCORD_TOKEN=...` 한 줄만 적어도 됩니다.

다른 경로를 쓰려면 러너 서비스 환경에 `SERVER_ENV_FILE=/원하는/경로/.env`를 넣습니다. systemd 서비스라면 `svc.sh`가 만든 유닛의 환경에 추가한 뒤 러너를 재시작합니다.

서버 파일 없이 GitHub 시크릿만 쓰려면 `/opt/discord-manager-bot/.env`를 만들지 말고 `SERVER_ENV_FILE`도 비웁니다. 저장소 **Settings → Secrets and variables → Actions**에는 `DISCORD_TOKEN`만 등록해도 배포가 진행됩니다. 아래의 나머지 이름은 선택입니다. 시크릿 값에 큰따옴표, 역슬래시, 줄바꿈이 있으면 배포 스크립트가 멈추고 서버 env 파일을 쓰라고 안내합니다.

### 시크릿 이름

CD 잡이 읽을 수 있는 GitHub Actions 시크릿입니다. 서버 env 파일을 쓰면 그 파일만 컨테이너에 들어갑니다. 파일을 쓰지 않을 때 필수는 `DISCORD_TOKEN`뿐입니다.

- `DISCORD_TOKEN`
- `DISCORD_GUILD_ID`
- `CHANNEL_IMAGE`
- `CHANNEL_VIDEO`
- `CHANNEL_LINK`
- `CHANNEL_FILE`
- `CHANNEL_TEXT`
- `SOURCE_CHANNELS`
- `DELETE_ORIGINAL`
- `ROUTE_PLAIN_TEXT`
- `EMBED_WAIT_MS`
- `LOG_LEVEL`

`CONFIG_PATH`와 `SERVER_ENV_FILE`은 GitHub 시크릿이 아닙니다.

### 4. main에 반영된 뒤 확인

`main`에 워크플로가 있는 상태로 푸시되면 CI가 돌고, 성공하면 홈서버 러너가 배포합니다. Actions 탭의 **CD**에서 `deploy` 로그를 확인합니다.

서버에서 컨테이너를 확인합니다.

```bash
docker ps --filter name=discord-manager-bot
docker logs -f --tail 100 discord-manager-bot
```

정상 시작 로그에는 봇 계정, 서버 이름, `destination ready`가 나옵니다. 로그는 JSON 한 줄씩이고 메시지 본문은 남기지 않습니다. 웹훅 URL이나 봇 토큰이 오류 문장에 섞이면 가린 뒤 출력합니다.

서버에서 직접 다시 배포하려면 저장소를 받아 `.env`를 둔 디렉터리에서 다음을 실행합니다.

```bash
docker compose -p discord-manager-bot up -d --build --force-recreate --remove-orphans
```

## 문제가 생길 때

- 아무 메시지도 안 옮겨지면 Message Content Intent, 봇이 그 채널을 볼 수 있는지, 대상 채널 ID, 출처 채널 목록을 확인합니다. 봇이 쓴 메시지와 대상 채널 메시지는 일부러 무시합니다.
- 원본이 남아 있으면 `DELETE_ORIGINAL`이 꺼져 있거나, 필요한 채널이 없거나, 전송 또는 삭제 권한이 없는 경우입니다. 삭제가 실패하면 재게시 복사본도 지우고 원본을 남깁니다. 권한을 고친 뒤 메시지를 다시 보내면 처리됩니다.
- 작성자가 봇 이름으로 보이면 웹훅 권한이 없어 임베드 폴백을 쓴 것입니다. 대상 채널의 웹후크 관리 권한을 확인합니다.
- 컨테이너가 바로 재시작되면 `docker logs discord-manager-bot`에 설정 오류나 로그인 실패가 있습니다. 토큰과 서버 ID를 확인합니다.
- 러너가 잡을 안 집으면 러너가 Idle인지, 라벨에 `self-hosted`가 있는지 확인합니다. Docker 권한 오류면 러너 사용자를 `docker` 그룹에 넣고 러너 서비스를 재시작합니다.
- `workflow_run` 배포는 기본 브랜치에 CD 워크플로가 들어가 있어야 동작합니다. 이 파일들이 `main`에 머지된 다음 푸시부터 자동 배포됩니다.
