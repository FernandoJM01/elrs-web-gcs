<p align="center">
  <img src="docs/images/hero.webp" alt="The pilot page with simulated video, next to an exploded view of the ground station" width="100%">
</p>

# Web Ground Control Station for ExpressLRS drones

**Fly a real FPV drone from a phone or laptop browser, with live video for several people and a safety core that decides what happens when the connection fails.**

![C](https://img.shields.io/badge/C-real--time_core-00599C?logo=c&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-no_build_step-F7DF1E?logo=javascript&logoColor=black)
![WebRTC](https://img.shields.io/badge/WebRTC-live_video-333333?logo=webrtc&logoColor=white)
![Raspberry Pi](https://img.shields.io/badge/Raspberry_Pi_4-PREEMPT-A22846?logo=raspberrypi&logoColor=white)
![Fusion](https://img.shields.io/badge/Fusion-3D_printed_case-F36D00)

Engineering capstone project (*Proyecto Terminal*), Universidad Iberoamericana, Mexico City, Fall 2026.

[Demo](#real-flights-what-happens-when-the-pilot-loses-control) · [Problem](#the-problem) · [Results](#measured-results) · [Features](#what-it-does) · [Architecture](#how-it-works) · [Safety](#safety-by-design) · [Enclosure](#the-enclosure) · [Run it](#run-it) · [Team](#team-and-contributions)

## At a glance

| 250 Hz | 33 ms | 781 ms | 0 |
|:---:|:---:|:---:|:---:|
| radio command stream | median control latency through an internet tunnel | mean camera-to-screen video latency | missed command slots in 5 test runs |

## Real flights: what happens when the pilot loses control

<table>
<tr>
<td width="36%"><img src="docs/images/demo-hover-then-land.webp" alt="Real flight: the pilot loses control, the drone hovers for about 7 seconds and then lands by itself"></td>
<td width="64%"><img src="docs/images/demo-pilot-handover.webp" alt="Real flight: the first pilot loses control, the drone hovers and a second signed-in pilot takes over from another phone"></td>
</tr>
<tr>
<td valign="top"><b>1. Hover, then land.</b> The drone waits about 7 seconds for the pilot to retake control. If nobody does, it descends and lands by itself.</td>
<td valign="top"><b>2. A second pilot takes over.</b> If another signed-in pilot is on standby, they can take control from their own phone while the drone hovers.</td>
</tr>
</table>

<sub>Lab flights controlled from phone browsers, shown at normal speed.</sub>

## The problem

An FPV drone is normally tied to one person holding one radio:

- **Cost:** closed commercial platforms for remote operation start at about $3,600 USD, by the team's estimate.
- **Location:** manual control depends on the handheld transmitter.
- **Isolation:** the live view stays in the pilot's goggles, so nobody else can follow the flight.

**Our answer** is a small box that connects the web to a standard ExpressLRS radio. Open a page, sign in and fly. Nothing to install.

| Option | Good at | Why we did not choose it |
|---|---|---|
| MAVLink ground station | web access, several users | not meant for agile manual flight |
| USB control from a PC | cheap, almost no delay | no remote or web access |
| **ExpressLRS web bridge** | **manual flight from a browser over a standard radio link** | **chosen** |

## Measured results

Three goals were frozen before the final presentation. All three were met, on real hardware with the propellers off.

| Goal | Target | Result |
|---|---|---|
| **Command timing:** 250 Hz stream to the radio | 99 % of frames ≤ 250 µs late, none over 1 ms | **99 % within 47–52 µs**, worst 289 µs, 0 missed (5 runs) |
| **Control latency:** browser to radio module, through a Cloudflare tunnel | ≥ 90 % of commands in ≤ 150 ms | **96.74 %** of 18,582 commands; median 33 ms, p99 50 ms |
| **Video latency:** camera to viewer's screen | ≥ 90 % of samples ≤ 999 ms | **44 of 44**; mean 781 ms, max 959 ms |

Pass or fail was decided on the lower bound of a 95 % Wilson interval, not on the raw percentage. On the local network, with a pilot and two viewers, 99.63 % of commands arrived within 50 ms and both viewers received 30 fps.

<details>
<summary><b>What these numbers do not cover</b></summary>

- Control latency ends when the Raspberry Pi writes to the radio module. The radio hop and the flight controller are not included.
- The tunnel test ran from the lab, without video viewers. A distant pilot adds their own internet delay.
- The video itself travelled over local Wi-Fi. Viewers on another network need a TURN relay, which has not been validated.

Full method and data: [`docs/goals/2026-11-07-frozen-goals.md`](docs/goals/2026-11-07-frozen-goals.md)
</details>

## What it does

<img src="docs/images/ui-desktop.webp" alt="Pilot page on a desktop: video, telemetry, link status and keyboard guide" width="100%">

<sub>The real interface running with simulated video and telemetry.</sub>

- **Three ways to fly:** touch sticks, keyboard, or a step mode for bench tests.
- **Live video for several viewers** over WebRTC, using the Pi's hardware encoder.
- **Status at a glance:** browser, core, radio and drone links, plus battery, signal, flight mode and latency.
- **Pilot accounts and handover:** one pilot flies, the next waits on standby and can take over if the first drops out.
- **Spanish and English**, with an optional spoken flight announcer.
- **Voice commands** for short, bounded moves: "turn right 90 degrees", "go up one meter", "take a picture".
- **AI scene description:** ask "what do you see?" and hear a description of the live view.
- **Greeting routine:** one button takes off, moves forward, turns to the audience, takes two photos and lands.

<table>
<tr>
<td width="58%"><img src="docs/images/ui-phone.webp" alt="Pilot page on a phone with two touch sticks"></td>
<td width="42%"><img src="docs/images/ui-greeting-photos.webp" alt="The two greeting photos shown over the video"></td>
</tr>
<tr>
<td align="center"><sub>Touch sticks on a phone</sub></td>
<td align="center"><sub>Greeting photos over the video (simulated)</sub></td>
</tr>
</table>

## How it works

```mermaid
flowchart TB
    P["Pilot: phone or laptop"]
    V["Viewers"]
    subgraph Pi["Raspberry Pi 4"]
        GW["Gateway (Node.js)"]
        CORE["crsf-core (C, real time)"]
        MTX["Video server (MediaMTX)"]
    end
    TX["ExpressLRS radio module"]
    RX["HD video receiver + capture"]
    D["Drone"]

    P -- "WebSocket, 50 Hz" --> GW
    GW -- "Unix socket" --> CORE
    CORE -- "CRSF over USB, 250 Hz" --> TX
    TX <-- "2.4 GHz: commands and telemetry" --> D
    D -. "FPV video" .-> RX
    RX -.-> MTX
    MTX -. "WebRTC" .-> P
    MTX -. "WebRTC" .-> V
```

**One rule shapes the design: the C core decides what the aircraft does.** The page and the gateway only pass requests along. If either one crashes, the core stops receiving fresh commands and starts its safety sequence.

| Engineering challenge | What we did |
|---|---|
| Send a frame every 4 ms on ordinary Linux | Gave the C loop its own CPU core, real-time priority and locked memory, and synchronised it with the radio module's clock |
| Keep video from delaying control | Moved video to the other three CPU cores, at lower priority |
| Never fly on old commands | The gateway drops commands older than 200 ms; the core ignores repeated or out-of-order ones |
| Trust the safety rules | Wrote them as pure logic with no hardware access, so every rule has unit tests |

The full design is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Safety by design

```mermaid
stateDiagram-v2
    direction TB
    [*] --> Disarmed
    Disarmed --> Armed: hold to arm, throttle at zero
    Armed --> Hover: no command for 300 ms
    Hover --> Armed: connection returns
    Hover --> Landing: 7 s without a pilot
    Landing --> Failsafe: landing time over
    Failsafe --> Disarmed: pilot confirms
```

- **Lost connection:** the drone holds position and waits for the pilot, then lands. The wait is configurable (we used 7 s) and off by default, because it needs a throttle calibrated for each drone. When off, the core goes straight to failsafe.
- **Dead-man control:** leaving the page or losing window focus releases control.
- **Voice never arms the drone.** Any manual input cancels a voice move.
- **Failsafe stays latched** until the pilot clears it, and flying again needs a new arm.

> [!WARNING]
> Remove the propellers for every bench test. Fly only within visual line of sight and follow local rules (NOM-107-SCT3 in Mexico). This is a student prototype, not a certified product.

## The enclosure

The whole ground station fits in a 3D-printed box of **182 × 162 × 86 mm** (plus 4 mm feet), designed in Autodesk Fusion.

<table>
<tr>
<td width="50%"><img src="docs/images/enclosure-exploded.webp" alt="Animated exploded view of the enclosure and the parts inside"></td>
<td width="50%"><img src="docs/images/enclosure-parts.webp" alt="Render of the three printed parts: base, shelf and lid"></td>
</tr>
<tr>
<td align="center"><sub>Exploded view of the full assembly</sub></td>
<td align="center"><sub>The three printed parts</sub></td>
</tr>
</table>

- **Two decks:** power bank, battery and capture adapter below; Raspberry Pi, video receiver and radio module above.
- **Modelled around the real parts:** each module was modelled first, so ports, plugs and cable bends have their own space.
- **Checked before printing:** a clash check across 304 solid bodies found no overlaps in the revision tested.
- **Finished look:** 3 mm walls, side and lid vents, antenna openings and flush two-colour lettering.

Printable STL files, which GitHub shows in 3D: [`hardware/enclosure/`](hardware/enclosure/)

## Requirements

| Project requirement | Status |
|---|---|
| Control from a standard browser, nothing to install | Done |
| Radio command stream up to 250 Hz | Done, measured |
| Live video for two or more viewers | Done, measured |
| React to a lost connection in under 1 s | Done: the core reacts after 300 ms |
| Hardware cost under $200 USD | Design target |
| Flights within visual line of sight only | Operating rule |

**Hardware**

| Part | Used here |
|---|---|
| Computer | Raspberry Pi 4 |
| Radio | BetaFPV ELRS Micro TX 1W, 2.4 GHz |
| Drone | BetaFPV Aquila20 HD |
| Video | BetaFPV P1 HD receiver and an HDMI-to-USB capture adapter |
| Power | USB power bank for the Pi, 2S battery for the radio |

**Software:** 64-bit Raspberry Pi OS / Debian 13, Node.js 22 or newer, GCC and Make. Python 3 for the analysis tools.

## Run it

On the Raspberry Pi, with the **propellers off**:

```bash
git clone https://github.com/FernandoJM01/elrs-web-gcs.git
cd elrs-web-gcs
sudo deploy/install.sh
```

Then follow the guides:

1. [Real-time setup on the Raspberry Pi](docs/setup/pi-realtime.md)
2. [Radio module](docs/setup/module.md)
3. [Aquila20](docs/setup/aquila20.md) or [Betaflight](docs/setup/betaflight.md) drone
4. [Voice commands](docs/setup/voice.md) (optional, needs an OpenAI API key)

### Tests

More than 750 automated tests cover the C core, gateway, web page, relay and analysis tools. Browser tests drive the full path, from Firefox to a simulated radio module.

```bash
make -C core test                         # C unit tests (Linux)
make -C core integration                  # C programs against a simulated radio module
(cd relay && npm ci && npm test)          # internet relay
(cd gateway && npm ci && npm test)        # gateway and web page
(cd gateway && npm run e2e)               # browser to simulated module
python3 -m unittest discover -s tools/analysis -t tools/analysis
```

### Repository map

| Folder | Contents |
|---|---|
| [`core/`](core/) | Real-time C core and command-line tools |
| [`gateway/`](gateway/) | HTTPS and WebSocket server |
| [`web/`](web/) | Pilot, viewer and admin pages |
| [`relay/`](relay/) | Experimental internet relay |
| [`hardware/`](hardware/enclosure/) | 3D-printable enclosure |
| [`tools/`](tools/) | Latency, video and fault-injection measurements |
| [`deploy/`](deploy/) | Installer, services and configuration |
| [`docs/`](docs/) | Architecture, designs, plans, test procedures and results |

## Limits and next steps

- **Video across networks:** add and validate a TURN relay.
- **Voice moves are timed, not position-controlled.** Distances depend on calibration, battery and wind.
- **Greeting routine:** earlier versions flew; the final sequence still needs a measured flight.
- **USB stability:** the radio module sometimes disconnected in tests and needs a sturdier connection.

## Team and contributions

A team project by **Fernando Juárez Medrano** ([@FernandoJM01](https://github.com/FernandoJM01)) and **Miguel Ángel Álvarez** ([@AustenLynn](https://github.com/AustenLynn)). The shared team repository is [AustenLynn/elrs-web-gcs](https://github.com/AustenLynn/elrs-web-gcs).

<img src="docs/images/team-lab.webp" alt="The two team members testing the pilot page on their phones in the lab" width="640">

<sub>Testing the pilot page on two phones in the IBERO lab.</sub>

> **About the commit history:** we worked side by side in the university lab and committed much of our shared work from Miguel's account. The number of commits per person doesn't show who wrote what.

Fernando's work includes:

- the touch, keyboard and step flight modes
- the pilot page's visual design and the guided failsafe recovery
- the presentation voice commands, scene description and greeting routine
- automatic video recovery
- the enclosure, from part models to printable files

Project mentor: Mario Ramírez Nería. The team used AI coding assistants during development; the workflow is described in [`docs/DEVELOPMENT-PROCESS.md`](docs/DEVELOPMENT-PROCESS.md).
