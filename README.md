# IMM2 Fan Control

An Umbrel app that monitors and controls the fan of an **IBM System x3100 M4** through its Integrated Management Module 2 (IMM2), using `ipmitool`.

This repository is an Umbrel Community App Store. The app is in [`ipmi-fan-control/`](ipmi-fan-control).

> Only use it on an IBM System x3100 M4. The raw IPMI commands are specific to its IMM2, and other servers may give them another meaning.

## 1. Prepare the server

Connect to the server:

```sh
ssh umbrel@umbrel.local
```

Load the IPMI modules now and check that the device exists:

```sh
sudo modprobe ipmi_si
sudo modprobe ipmi_devintf
ls -l /dev/ipmi0
```

Load them at every boot:

```sh
for module in ipmi_si ipmi_devintf; do
  grep -qx "$module" /etc/modules || echo "$module" | sudo tee -a /etc/modules
done
```

An umbrelOS update can replace system files such as `/etc/modules`. The app also loads both modules every time it starts (`hooks/pre-start`), so it keeps working if that happens.

## 2. Install the app

The first install builds the image on the server. It needs internet access and can take a few minutes.

### Option A: from GitHub

1. Push this repository to `https://github.com/zwillianmattos/ipmi-fan-control`, on the `main` branch. It must be public.
2. In umbrelOS, open **App Store**, then the **⋯** menu, then **Community App Stores**.
3. Add `https://github.com/zwillianmattos/ipmi-fan-control`.
4. Open the **IPMI** store and install **IMM2 Fan Control**.

The files in `hooks/` must stay executable. If you committed from Windows, run:

```sh
git update-index --chmod=+x ipmi-fan-control/hooks/pre-start ipmi-fan-control/hooks/pre-update
```

### Option B: copy the files directly

From this folder on your computer:

```sh
STORE=/home/umbrel/umbrel/app-stores/getumbrel-umbrel-apps-github-53f74447
chmod +x ipmi-fan-control/hooks/*
rsync -av --exclude=node_modules --exclude=.gitkeep ipmi-fan-control/ "umbrel@umbrel.local:$STORE/ipmi-fan-control/"
ssh -t umbrel@umbrel.local "sudo umbreld client apps.install.mutate --appId ipmi-fan-control"
```

umbrelOS replaces that store folder when it refreshes the official App Store. The installed app keeps working, but you must copy the folder again before you update it this way.

Open the app from the Umbrel home screen or at `http://umbrel.local:8463`. It uses your Umbrel login.

## 3. Choose a mode

The app starts in **BMC Auto**, so nothing changes until you pick another mode.

| Mode | What it does |
| --- | --- |
| **App Auto** | The app picks the speed from CPU temperature, how fast it is rising, and ambient temperature |
| **Smart Temp Curve** | You set the fan power for each temperature by dragging points on a chart |
| **Manual Fixed %** | One fixed speed, from 15% to 100% |
| **BMC Auto** | The IMM2 controls the fan and the app only watches |

The curve uses the higher of the CPU and ambient temperatures, with straight lines between the points.

## Protection

- **Failsafe:** at 80 °C CPU or 42 °C ambient, the fan goes to 100% in every mode, BMC Auto included. It ends when the temperature is 5 °C (CPU) or 2 °C (ambient) below the limit. Settings can lower the limits but not raise them, and can hand the fan to the BMC instead.
- **Minimum speed:** no command below 15% is ever sent.
- **Persistence:** the active speed is sent again every 10 seconds, because the IMM2 can drop it without notice.
- **No CPU temperature:** after three missed readings the BMC takes over.
- **App stopped:** a normal stop, restart, update or uninstall gives control back to the BMC. After a sudden kill or a power cut the IMM2 may keep the last speed until the app starts again.

## API

All requests need an Umbrel session when they go through the app port.

| Request | Body |
| --- | --- |
| `GET /api/status` | |
| `GET /api/history?range=3600` | Range in seconds: `900`, `3600`, `21600` or `86400` |
| `POST /api/mode` | `{"mode": "auto"}`, or `smart`, `curve`, `manual` |
| `POST /api/manual` | `{"percent": 30}` |
| `POST /api/curve` | `[{"temp": 25, "speed": 20}, {"temp": 50, "speed": 40}]` |
| `POST /api/settings` | `{"pollIntervalSeconds": 10, "hysteresis": 3, "minimumPercent": 15, "failsafeCpu": 80, "failsafeAmbient": 42, "failsafeAction": "max"}` |

`auto` is BMC Auto and `smart` is App Auto. `/api/manual` and `/api/curve` save the values without changing the mode.

Settings are saved in `data/config.json` inside the app's data folder. Chart history covers 24 hours, is kept in memory, and starts again when the app restarts.

## Troubleshooting

```sh
sudo umbreld client apps.logs.query --appId ipmi-fan-control
sudo docker exec ipmi-fan-control_server_1 ipmitool sensor
```

| Problem | What to check |
| --- | --- |
| The app does not start and mentions `/dev/ipmi0` | Repeat step 1. Without the device Docker cannot create the container |
| The app does not start after a reboot without internet | umbrelOS checks the image build at every start and may need to reach Docker Hub. Start the app again when the connection is back |
| "The BMC is not answering" | Run the `ipmitool sensor` command above. The app retries by itself |
| "CPU temperature is not available" | Run `sudo modprobe coretemp` on the server |

To give the fan back to the BMC, select **BMC Auto** or stop the app.

## Updates

Raise `version` in `umbrel-app.yml` and push. `hooks/pre-update` copies the new source files, because umbrelOS only copies the compose file, manifest and hooks by itself.
