# Homebridge Hisense Air Conditioner (Ayla LAN)

<p align="center"><img src="assets/plugin-icon.png" alt="Hisense Air Conditioners plugin icon" width="128"></p>

This is an early local-network port of the Ayla protocol used by the Home
Assistant integration [cvladan/hassio-hacs-hisense-aircon](https://github.com/cvladan/hassio-hacs-hisense-aircon).
It uses the device LAN key and key ID obtained through the plugin setup wizard
or entered manually. It does not need the HiSmart Life account for normal control.

The plugin exposes a HomeKit thermostat per configured air conditioner. Its
Settings page can discover devices through a HiSmart Life/Hisense Ayla account
or accept manual LAN key details. Cloud discovery is a one-time setup step: the
email and password are used for the HTTPS sign-in and are not stored in the
Homebridge config or plugin logs. The selected device's Ayla LAN key and key ID
are stored locally because they are needed for ongoing local control. The
callback IP is suggested from the route to the AC; the callback listener uses
one fixed shared port (8126) for all configured devices. Its LAN address is detected automatically from the route to an AC. Docker installs should use host networking; Docker Desktop for Mac may require setting `HISENSE_CALLBACK_ADDRESS` because its host networking uses a virtual address.

The Settings page also lets you choose which optional HomeKit controls to show
per device: vertical airflow, fan speed, Sleep, Fast heating/cooling, Quiet
mode, Energy saving, temperature unit sync, Fan-only mode, and Dry mode. Apple
Home accessory details use the configured manufacturer, model, serial number,
firmware revision, and hardware revision. Enter values only when confirmed on
the appliance label or in its diagnostics. The Wi-Fi MAC remains the stable
internal accessory identifier and is not presented as the serial number.

## Install

Search for **Hisense Air Conditioners** in the Homebridge Plugins page, or
install `homebridge-hisense-aircon` from the Homebridge UI. After installation,
open the plugin settings, sign in with the matching HiSmart Life region, select
the air conditioner, and add it to Homebridge. The platform name and callback
port are fixed; the LAN callback address is detected during setup.

## Configuration

Configure the platform from Homebridge's plugin Settings page. The Homebridge
configuration is JSON (not YAML); the Settings page edits it for you. Use
account discovery for a first setup, or use the manual config below if cloud
discovery is unavailable. The values are examples; keep the LAN key private.

```json
{
  "platform": "HisenseAircon",
  "name": "Hisense Air Conditioners",
  "callbackAddress": "192.168.1.20",
  "callbackPort": 8126,
  "devices": [
    {
      "name": "Bedroom AC",
      "address": "192.168.1.50",
      "macAddress": "02:00:00:00:00:01",
      "lanKey": "REPLACE_WITH_PRIVATE_LAN_KEY",
      "lanKeyId": 1,
      "manufacturer": "Hisense",
      "model": "Example model",
      "serialNumber": "",
      "firmwareRevision": "",
      "hardwareRevision": "",
      "sleepLevel": 1,
      "features": {
        "verticalSwing": true,
        "fanSpeed": false,
        "sleepMode": false,
        "fastHeatCool": false,
        "quietMode": false,
        "energySaving": false,
        "temperatureUnit": false,
        "fanOnlyMode": false,
        "dryMode": false
      }
    }
  ]
}
```

Home Assistant commonly uses callback port 8123. Homebridge uses the fixed
callback port 8126. Only one controller should register its callback with the
appliance at a time. For a live migration, stop the Home Assistant Hisense
entry before Homebridge takes over; otherwise their registrations can overwrite
each other's callback address. One Homebridge listener routes callbacks to the
right AC by source IP, so multiple devices do not need separate ports.

Only selected optional controls are registered as HomeKit services. Sleep
mode uses the configured level (1–4). Fan-only and Dry are separate switches
because the standard HomeKit thermostat mode selector does not include them.

Cloud discovery follows the login/device lookup used by the upstream
[Hisense Home Assistant integration](https://github.com/cvladan/hassio-hacs-hisense-aircon).
The embedded app identifiers are public client identifiers; they are not the
user's account credentials. The port follows the upstream GPL-3.0-or-later
project. See the upstream
[license](https://github.com/cvladan/hassio-hacs-hisense-aircon/blob/v1.6.0/LICENSE).
