# Ctrl-IRL

![ctrlirl](docs/img/hero.svg)

<div style="float: left; margin-right: 20px;">
<img src="logo-ctrlirl.png" alt="Ctrl-IRL" width="240" />
</div>

Řídicí aplikace založená na Bun pro streamování. Jeden modulární klient zařízení spouští zvolenou roli a volitelný ovládací server umožňuje spravovat celou skupinu zařízení v prohlížeči.
Každá funkce je **samostatný modul**, který mluví se zbytkem systému pouze přes **capability bus**. Klient zařízení běží vždy právě s jednou **rolí** (deklarativní sadou modulů a capabilities), zatímco volitelný **ovládací server** spravuje skupinu zařízení z prohlížeče. Tentýž modulární systém pohání obě strany: modulové zařízení běží na boxu, serverové moduly pohánějí dashboardy a overlaye.

[English version](README.md)

[![Build & Release](https://img.shields.io/github/actions/workflow/status/majklovec/ctrlirl/release.yml?style=flat-square&label=release)](https://github.com/majklovec/ctrlirl/actions)
[![Version](https://img.shields.io/github/v/tag/majklovec/ctrlirl?style=flat-square&label=version)](https://github.com/majklovec/ctrlirl/releases)
[![Bun](https://img.shields.io/badge/Bun-1.x-f9f1e1?style=flat-square&logo=bun)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
<br clear="all"/>

## Architektura

![Architecture](docs/img/architecture.svg)

- **Klient zařízení** (`client/`) — běží na streamovacím boxu. Vybere si roli a spustí moduly, které tato role deklaruje.
- **Ovládací server** (`server/`) — volitelný. Agreguje telemetrii ze zařízení, obsluhuje dashboard a vystavuje overlaye pro OBS.
- **Moduly** — jednotka funkcionality. Každý modul je adresář s backendem (Bun, bez DOM) a volitelným frontendem (karta stránky zařízení, widget dashboardu, prvek overlaye).
- **Capability bus** — jediný způsob, jak na sebe moduly mluví. Moduly **poskytují** pojmenované capabilities a **spotřebovávají** je podle jména; jádro překládá požadavky a události, aniž by vědělo, co znamenají.
- **Role** — deklarativní sady modulů. Role sama neobsahuje žádnou logiku; jen jmenuje, které moduly mají být spuštěny.

## Role

![Roles](docs/img/roles.svg)

Role je adresář pod `client/roles/<role>/` s `role.json`, který vyjmenuje moduly k načtení. Klient zařízení běží vždy právě s jednou rolí, vybíranou přepínačem `--role`.

| Role                | Co dělá                                                           | Klíčové moduly                                              | Capabilities, které poskytuje / spotřebovává                                                       |
| ------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `encoder` (výchozí) | Spouští ctrlirl-coder s vestavěným SRTLA odesílačem               | `encoder`, `network`, `srtla`, `modems`, `ctrlink_streamer` | poskytuje `network.uplinks`, `network.ctrlink`; spotřebovává `network.interfaces`, `modems.source` |
| `obs`               | Připojuje se k OBS Studio a vystavuje přepínač scén               | `obs`                                                       | poskytuje `streamdeck.events`                                                                      |
| `broadcaster`       | SRTLA ingress + RTMP výstup přes ffmpeg                           | `broadcaster`                                               | poskytuje `streamdeck.events`                                                                      |
| `ctrlink_relay`     | Rozšiřuje LAN uplinky relé k enkodéru pomocí tunelů plain-UDP↔TUN | `ctrlink_relay`, `network`, `modems`                        | poskytuje `network.ctrlink` (nabídky tunelů pro každý uplink)                                      |

<!-- IMAGE: device dashboard / role picker — e.g. ![Roles](docs/img/roles.png) -->

Názvy capabilities v posledním sloupci jsou jen ilustrativní. Zdrojem pravdy je registrace v `backend.ts` každého modulu.

## Moduly

Moduly jsou jednotkou funkcionality. Každý žije ve vlastním adresáři a vystavuje:

- `backend.ts` — kód na straně Bun (bez DOM). Registruje capabilities, obsluhy událostí a lifecycle hooky.
- `frontend.tsx` — volitelný. Karta stránky zařízení, widget dashboardu nebo prvek overlaye.
- `setup.tsx` — volitelný. Kroky nastavování zařízení, načítané nezávisle na živých kartách.
- typy, styly a i18n specifické pro modul.

Modul **nikdy nejmenuje roli**. Zná jen capabilities, které poskytuje, a capabilities, které spotřebovává. Role je propojí dohromady.

### Modulové zařízení

Tyto běží na boxu, pod `client/modules/`.

| Modul              | Popis                                                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `encoder`          | Spouští a sleduje `ctrlirl-coder` s volitelným výstupem nativního SRT nebo agregovaného SRTLA. Objevování pipeline, automatický restart, živý bitrate.                                                                 |
| `network`          | Objevování rozhraní, výběh bondu a živý `ip monitor`. Poskytuje `network.interfaces` (detekce + bond + hooky pro reconcile).                                                                                           |
| `srtla`            | Zdrojové směrování nohy SRTLA (`ip rule`/`ip route` tabulky per uplink), soubor uplinků SRTLA a failover výchozí cesty. Jen enkodér. Poskytuje `network.uplinks`.                                                      |
| `modems`           | Integrace ModemManageru (`mmcli`) — stav modemů, akce zapnout/vypnout/reset/připojit, výběr RAT pásem, autodial a dual-stack UDP keepalive, který drží otevřený bearer mobilního připojení. Poskytuje `modems.source`. |
| `obs`              | Nativní připojení obs-websocket v5; předává události do toku událostí zařízení.                                                                                                                                        |
| `broadcaster`      | SRTLA ingress + publikování RTMP přes ffmpeg.                                                                                                                                                                          |
| `ssh`              | Správa sshd a handling hesel SSH účtů.                                                                                                                                                                                 |
| `ctrlink_relay`    | Vytváří na relé boxu jednu nohu plain-UDP↔TUN pro každý uplink (TUN nohy `rtltun_<if>`, viz **Ctrlink** níže).                                                                                                         |
| `ctrlink_streamer` | Vytváří odpovídající virtuální TUN rozhraní `rltun<R>_<if>` na enkodéru a registruje jejich IP jako uplinky SRTLA, takže každý relé uplink poskytuje plný internetový egress.                                          |
| `led`              | Řídí LED diody Pi desky (modrá / zelená) přes jejich sysfs spouštěče; pojmenované stavy umožňují jiným modulům značit svou fázi. Poskytuje `led.control`.                                                              |
| `speedtest`        | Spouští `librespeed-cli` proti serveru LibreSpeed a živě streamuje NDJSON průběh do karty zařízení.                                                                                                                    |
| `streamdeck`       | Čte stisknutí Elgato Stream Deck přes USB HID; pushuje události `streamdeck.press` / `.release` a poskytuje `streamdeck.events`.                                                                                       |
| `systeminfo`       | Telemetrie hardwaru nezávislá na desce (CPU, disk, síť, teploty) od automaticky detekovaného providera.                                                                                                                |
| `software_update`  | apt-based aktualizace systému se streamovaným průběhem `dist-upgrade` a detekcí restartu; opt-in v rámci role (`optional-off`).                                                                                        |
| `uvc`              | Čte/zapisuje standardní ovládání UVC (jas, kontrast, gain, expozice, ostření, zoom) USB webkamer. Poskytuje `uvc.devices`.                                                                                             |
| `wifi`             | WiFi uplink přes NetworkManager (`nmcli`) — skenování, připojení/odpojení, uchování parametrů sítě.                                                                                                                    |

### Serverové moduly

Tyto běží uvnitř ovládacího serveru / dashboardu, pod `server/pages/<slice>/modules/` (nebo jako prvek overlaye se svým vlastním backendem), a načítají se jen když je jejich slice aktivní.

| Modul              | Popis                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stats`            | Widgety statistik kanálů per platforma (YouTube, Twitch, Kick) s živými grafy; kanály se odebírají z globálních definic kanálů projektu.                    |
| `chat`             | Serverový chat hub — jeden provider na kanál platformy sdílený všemi chat widgety, zásobuje dashboard a prvek overlaye OBS; kanály jsou definovány globálně per projekt; TTS předčítá zprávy nahlas. |
| `deck`             | Widget dashboardu skupiny zařízení („Buttons“) — virtuální StreamDeck napříč zařízeními; tlačítko spustí metodu jiného modulu na zařízení, které jmenuje. |
| `overlay_elements` | Vestavěné prvky overlaye OBS (frontendové pluginy) plus WebSocket trasa pro scene-token chat toku.                                                        |
| `webrtc`           | Samostatný WebRTC prvek overlaye: publikuje feed z telefonu (kamera/obrazovka) do overlaye přes vlastní signaling backend.                                |

### Capability bus

![Capability bus](docs/img/capability-bus.svg)

Moduly komunikují **pouze přes capability bus** — nikdy přímým importem.

- **Capability** je pojmenovaná smluva (např. `network.uplinks`, `modems.source`, `stream.encoder`).
- Modul **poskytuje** capability registrací ve své backend registraci.
- Jiný modul ji **spotřebovává** požádáním busu o dané jméno.
- Jádro neví o jednotlivých capabilities nic — překládá jen požadavky a události podle jména.

To z modulů dělá vyměnitelné a role deklarativní: výměna implementace je otázka poskytnutí stejného názvu capability pod jiným modulem.

## Projekty — globální definice kanálů

Projekty jsou sdílené kontejnery, na které se navazují dashboardy, zařízení i overlaye. Každý projekt uchovává **globální seznam kanálů** (až 16 dvojic platforma+kanál napříč YouTube, Twitch, TikTok a Kick), ze kterého čerpají všechny channel widgety i overlay chat prvky — není potřeba konfigurovat kanály zvlášť pro každý widget nebo prvek.

- **Dashboard channel widgety** (chat, chatters, lastchatters, stats) automaticky zobrazují data pro všechny kanály definované v projektu; widget statistik přeskočí platformy, které neoceňuje (TikTok).
- Stránky dashboardů si při otevření vyžádají kanály projektu a uložená data widgetů najednou, bez čekání na WebSocket. Živé aktualizace dál přicházejí přes WebSocket.
- **Overlay chat prvky** (chat, featured) streamují z kanálů projektu — definovány jednou, použity všude.
- Seznam kanálů se edituje na stránce projektu (`/projects/<id>/`) přes project API (`GET` / `PATCH /api/projects/:id/channels`; zápis má owner/editor) a ostatním stránkám se poskytuje přes capability `projectChannels`; změny se živě promítnou do otevřených dashboardů i overlayů.
- Uložené per-widget kanálové pole ze starých verzí se zachovávají, ale přejímají se definice projektu — stávající dashboardy se při upgradu přesunou na kanály projektu.
- Projekt může mít více dashboardů a overlayů; všechny sdílejí stejné definice kanálů.

## Ctrlink — transport uplinků

![Ctrlink](docs/img/ctrlink.svg)

Ctrlink rozšiřuje LAN uplinky boxu CtrLink k enkodéru, takže se k enkodéru může Internetu (nebo jiným cílům) dostat přes ně. Je to **plain-UDP↔TUN** transport složený ze dvou spolupracujících modulů:

- **`ctrlink_relay`** (na boxu CtrLink) — vytvoří jednu TUN nohu `rtltun_<uplink>` pro každý uplink, každou spárovanou s UDP socketem, egress policy routou a NAT.
- **`ctrlink_streamer`** (na enkodéru) — vytvoří odpovídající virtuální TUN rozhraní `rltun<R>_<if>`. Každé se stane směrovatelným uplinkem, který enkodér může využít pro plný internetový egress přes daný relé uplink.

Protože se jedná o L3 (směrovaná, ne mostovaná), každá noha dostává své per-slot adresování a enkodér směruje provoz per uplink, takže vif je plnohodnotným uplinkem i pro SRTLA. To se hodí, když potřebuje enkodér spolehlivou internetovou (nebo site) cestu přes uplinky boxu CtrLink — například jako mobilní zálohu.

Tunely se vyjednávají přes stejný control kanál, který nese discovery SRTLA, takže mezi oběma boxy není potřeba otevírat žádné další porty nad to, co SRTLA už používá.

## Požadavky

- [Bun](https://bun.sh) — runtime pro klienta zařízení i ovládací server
- Linux s `iproute2` a `iptables`/`nftables` pro bonding a policy routing
- `ModemManager` (`mmcli`) pro modul `modems`
- [ctrlirl-coder](https://github.com/majklovec/ctrlirl-coder) (enkodér, s vestavěným SRTLA odesílačem) a `srtla_rec` (broadcaster)
- `ffmpeg` pro modul `broadcaster`
- `sshd` pro modul `ssh`
- `librespeed-cli` pro modul `speedtest` (když chybí, stáhne se automaticky z GitHub releases)
- `nmcli` (NetworkManager) pro modul `wifi`
- Nativní addon `usb` (a libusb) pro modul `uvc`

Moduly kontrolují své vlastní závislosti při startu a vypíší, co chybí.

## Začínáme

### Instalace přes apt (Linux)

Klient zařízení je publikovaný jako deb balíček `ctrlirl` z [podepsaného apt repozitáře](https://majklovec.github.io/ctrlirl/) projektu. Přidejte repozitář a nainstalujte:

```sh
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://majklovec.github.io/ctrlirl/deb/ctrlirl.asc -o /etc/apt/keyrings/ctrlirl.asc
echo "deb [signed-by=/etc/apt/keyrings/ctrlirl.asc] https://majklovec.github.io/ctrlirl/deb ctrlirl main" | sudo tee /etc/apt/sources.list.d/ctrlirl.list
sudo apt-get update
sudo apt-get install ctrlirl
```

Balíček instaluje klienta do `/opt/ctrlirl`; roli spustíte pomocí `/opt/ctrlirl/ctrlirl --host 0.0.0.0 <role>`.

### Klient zařízení

Na Debian/Ubuntu nainstalujete závislosti enkodéru pomocí:

```sh
sudo bun client/backend/client.ts --role encoder install --install-deps
```

Instalátor stáhne poslední upstream balíček `ctrlirl-coder`. Musí podporovat `--av-delay-ms` a `--unmanaged-bitrate` (v1.3.9 ne). Pro lokální build nasměrujte `ENCODER_BIN` na binárku s přibaleným `libsrt.so.1.5` vedle ní, nebo při instalaci nastavte `CTRLIRL_CODER_DEB` na odpovídající lokální deb balíček. Pro image zařízení použijte `docker compose build --build-arg CTRLIRL_CODER_DEB=ctrlirl-coder.deb` s tímto balíčkem v kontextu buildu aplikace.

Při upgradu odstraňte případné staré přepisy `ENCODER_BIN` pro belacoder/ceracoder. Nahraďte `--ceracoder-conf`/`CERACODER_CONF` za `--encoder-conf`/`ENCODER_CONF`, pokud potřebujete vlastní cestu pro generované TOML. Uložené nastavení bitrate zůstává zachováno.

Roli spustíte přímo:

```sh
sudo bun client/backend/client.ts --role encoder
```

## Logování

Klient zařízení i ovládací server logují přes [Pino](https://getpino.io) na stdout — strukturovaný JSON ve produkci, přehledně tvarovaný ve vývojovém terminálu.

- `LOG_LEVEL` nastavuje minimální úroveň (`trace | debug | info | warn | error | fatal`); ve vývojovém terminálu je to výchozně `debug`, jinak `info`.
- Event log webového UI (deník nahraných událostí z `--log-file`) je samostatný, operátorem orientovaný pohled — každá nahraná událost se objeví i v logu procesu.

## Hlášení chyb (Sentry)

Klient zařízení i ovládací server umějí hlásit nezachycené výjimky, nezpracovaná rejection a volání `captureException()` do [Sentry](https://sentry.io). Je to čistě opt-in přes proměnné prostředí:

- Nastavením `SENTRY_DSN` v `.env` reporting zapnete. Bez něj jsou všechny Sentry kódové cesty no-op a nic se nemění.
- Hlášení jsou označena release odvozeným z názvu balíčku, verze a role — ovládací server je `name-server@version` (např. `ctrlirl-server@12.2.0`) a klient zařízení `name-<role>@version` (např. `ctrlirl-encoder@12.2.0`) — takže na první pohled poznáte, který box hlásil. `SENTRY_RELEASE` to přepíše, pokud potřebujete vlastní hodnotu. Produkční běhy používají `NODE_ENV=production`, takže události automaticky padají do produkčního prostředí.
- Telemetrie je vzorkovaná: `tracesSampleRate` je `1.0` ve vývoji a `0.2` v produkci.
- Tracing přes diagnostics kanál funguje všude: vývojové skripty a Docker obrazy preloadují `@sentry/bun/import` a zkompilované binárky dostanou SDK build-time transformaci přes [scripts/build_binary.ts](scripts/build_binary.ts). Upload source-map není povolený — vyžaduje CI secret `SENTRY_AUTH_TOKEN`.

## Observabilita (Prometheus metriky)

Ctrl-IRL vystavuje Prometheus metriky nativně — žádný externí exporter. Modulové zařízení publikují gauges/countery do per-device registru; jádro zařízení pushuje snapshoty přes remote transport a ovládací server agreguje poslední snapshot per projekt a vykresluje vše ve formátu Prometheus text na `GET /metrics`, s autentizací **project tokenem** (který zároveň určuje, která zařízení se zobrazí):

```bash
curl -H "Authorization: ****** token>" http://ctrl-irl:8090/metrics
```

Serverově nativní metriky (`ctrlirl_server_*`) sledují dobu trvání požadavků a živá WebSocket připojení. Celý pipeline se dá vypnout přes `CTRLIRL_METRICS_ENABLED=false` na zařízeních. Kompletní katalog metrik, scrape konfigurace, alert pravidla a recept pro přidání metriky najdete v [docs/metrics.md](docs/metrics.md).
