'use strict';

class HisenseAccessory {
  constructor(platform, accessory, config, client) {
    this.platform = platform;
    this.accessory = accessory;
    this.config = config;
    this.client = client;
    this.state = {};
    this.features = {
      verticalSwing: true,
      fanSpeed: false,
      sleepMode: false,
      fastHeatCool: false,
      quietMode: false,
      energySaving: false,
      temperatureUnit: false,
      fanOnlyMode: false,
      dryMode: false,
      ...(config.features || {}),
    };
    this.sleepLevel = Math.min(4, Math.max(1, Number(config.sleepLevel) || 1));
    this.switchServices = {};
    const { Service, Characteristic } = platform.hap;
    const previousService = accessory.getService(Service.HeaterCooler);
    if (previousService) accessory.removeService(previousService);
    let service = accessory.getService(Service.Thermostat);
    if (!service) service = accessory.addService(Service.Thermostat, config.name);
    this.service = service;

    const information = accessory.getService(Service.AccessoryInformation);
    information
      .setCharacteristic(Characteristic.Manufacturer, config.manufacturer || 'Hisense')
      .setCharacteristic(Characteristic.Model, config.model || 'Ayla LAN')
      // The MAC address remains the stable accessory identity; it is not the AC serial number.
      .setCharacteristic(Characteristic.SerialNumber, config.serialNumber || '')
      .setCharacteristic(Characteristic.FirmwareRevision, config.firmwareRevision || '')
      .setCharacteristic(Characteristic.HardwareRevision, config.hardwareRevision || '');

    service.getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .onGet(() => this.currentMode());

    service.getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .setProps({
        validValues: [
          Characteristic.TargetHeatingCoolingState.OFF,
          Characteristic.TargetHeatingCoolingState.HEAT,
          Characteristic.TargetHeatingCoolingState.COOL,
          Characteristic.TargetHeatingCoolingState.AUTO,
        ],
      })
      .onGet(() => this.targetMode())
      .onSet(async (value) => {
        const modes = {
          [Characteristic.TargetHeatingCoolingState.HEAT]: 1,
          [Characteristic.TargetHeatingCoolingState.COOL]: 2,
          [Characteristic.TargetHeatingCoolingState.AUTO]: 4,
        };
        if (value === Characteristic.TargetHeatingCoolingState.OFF) {
          await this.client.setProperty('t_power', 0);
          return;
        }
        await this.client.setProperties([
          { name: 't_power', value: 1 },
          { name: 't_work_mode', value: modes[value] },
        ]);
      });

    service.getCharacteristic(Characteristic.CurrentTemperature)
      .onGet(() => finiteNumber(this.state.f_temp_in, 20));
    service.getCharacteristic(Characteristic.TargetTemperature)
      .onGet(() => finiteNumber(this.state.t_temp, 24))
      .onSet((value) => this.client.setProperty('t_temp', Math.round(Number(value))));
    service.getCharacteristic(Characteristic.TemperatureDisplayUnits)
      .onGet(() => this.temperatureUnit())
      .onSet((value) => this.features.temperatureUnit
        ? this.client.setProperty('t_temptype', Number(value))
        : undefined);

    this.configureSwitch('verticalSwing', 'Vertical Swing', 'vertical-swing',
      't_fan_power', (value) => value ? 1 : 0);
    this.configureSwitch('fastHeatCool', 'Fast heating/cooling', 'hisense-fast-heat-cool',
      't_temp_heatcold', (value) => value ? 1 : 0);
    this.configureSwitch('quietMode', 'Quiet Mode', 'hisense-quiet-mode',
      't_fan_mute', (value) => value ? 1 : 0);
    this.configureSwitch('energySaving', 'Energy saving', 'hisense-energy-saving',
      't_eco', (value) => value ? 1 : 0);
    this.configureSwitch('sleepMode', 'Sleep Mode', 'hisense-sleep-mode', 't_sleep',
      (value) => value ? this.sleepLevel : 0);
    this.configureModeSwitch('fanOnlyMode', 'Fan only', 'hisense-fan-only-mode', 0);
    this.configureModeSwitch('dryMode', 'Dry mode', 'hisense-dry-mode', 3);
    this.configureFanSpeed();
  }

  update(name, value) {
    this.state[name] = value;
    this.refreshCharacteristics();
  }

  refreshCharacteristics() {
    const C = this.platform.hap.Characteristic;
    this.service.updateCharacteristic(C.CurrentHeatingCoolingState, this.currentMode());
    this.service.updateCharacteristic(C.TargetHeatingCoolingState, this.targetMode());
    for (const [feature, service] of Object.entries(this.switchServices)) {
      service.updateCharacteristic(C.On, this.switchState(feature));
    }
    if (this.fanService) {
      this.fanService.updateCharacteristic(C.Active,
        this.isOn() ? C.Active.ACTIVE : C.Active.INACTIVE);
      this.fanService.updateCharacteristic(C.RotationSpeed,
        fanSpeedPercent(this.state.t_fan_speed));
    }
    if (Number.isFinite(Number(this.state.f_temp_in))) {
      this.service.updateCharacteristic(C.CurrentTemperature, Number(this.state.f_temp_in));
    }
    if (Number.isFinite(Number(this.state.t_temp))) {
      this.service.updateCharacteristic(C.TargetTemperature, Number(this.state.t_temp));
    }
    this.service.updateCharacteristic(C.TemperatureDisplayUnits, this.temperatureUnit());
  }

  configureSwitch(feature, label, subtype, property, fromOn) {
    const { Service, Characteristic } = this.platform.hap;
    let service = this.accessory.getServiceById(Service.Switch, subtype);
    if (!this.features[feature]) {
      if (service) this.accessory.removeService(service);
      return;
    }
    if (!service) service = this.accessory.addService(Service.Switch, this.config.name + ' ' + label, subtype);
    this.switchServices[feature] = service;
    service.getCharacteristic(Characteristic.On)
      .onGet(() => this.switchState(feature))
      .onSet((value) => this.client.setProperty(property, fromOn(Boolean(value))));
  }

  configureModeSwitch(feature, label, subtype, mode) {
    const { Service, Characteristic } = this.platform.hap;
    let service = this.accessory.getServiceById(Service.Switch, subtype);
    if (!this.features[feature]) {
      if (service) this.accessory.removeService(service);
      return;
    }
    if (!service) service = this.accessory.addService(Service.Switch, this.config.name + ' ' + label, subtype);
    this.switchServices[feature] = service;
    service.getCharacteristic(Characteristic.On)
      .onGet(() => this.switchState(feature))
      .onSet((value) => {
        if (value) {
          return this.client.setProperties([
            { name: 't_power', value: 1 },
            { name: 't_work_mode', value: mode },
          ]);
        }
        return this.client.setProperty('t_work_mode', 4);
      });
  }

  configureFanSpeed() {
    const { Service, Characteristic } = this.platform.hap;
    const serviceId = 'hisense-fan-speed';
    let service = this.accessory.getServiceById(Service.Fanv2, serviceId);
    if (!this.features.fanSpeed) {
      if (service) this.accessory.removeService(service);
      return;
    }
    if (!service) service = this.accessory.addService(Service.Fanv2, this.config.name + ' Fan', serviceId);
    this.fanService = service;
    service.getCharacteristic(Characteristic.Active)
      .onGet(() => this.isOn() ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE)
      .onSet((value) => this.client.setProperty('t_power',
        value === Characteristic.Active.ACTIVE ? 1 : 0));
    service.getCharacteristic(Characteristic.RotationSpeed)
      .onGet(() => fanSpeedPercent(this.state.t_fan_speed))
      .onSet((value) => this.client.setProperty('t_fan_speed', fanSpeedValue(value)));
  }

  switchState(feature) {
    if (feature === 'verticalSwing') return isOn(this.state.t_fan_power);
    if (feature === 'fastHeatCool') return isOn(this.state.t_temp_heatcold);
    if (feature === 'quietMode') return isOn(this.state.t_fan_mute);
    if (feature === 'energySaving') return isOn(this.state.t_eco);
    if (feature === 'sleepMode') return Number(this.state.t_sleep) > 0;
    if (feature === 'fanOnlyMode') return this.isOn() && workMode(this.state.t_work_mode) === 0;
    if (feature === 'dryMode') return this.isOn() && workMode(this.state.t_work_mode) === 3;
    return false;
  }

  temperatureUnit() {
    const C = this.platform.hap.Characteristic.TemperatureDisplayUnits;
    if (!this.features.temperatureUnit) return C.CELSIUS;
    return Number(this.state.t_temptype) === 1 ? C.FAHRENHEIT : C.CELSIUS;
  }

  isOn() {
    return isOn(this.state.t_power);
  }

  targetMode() {
    const C = this.platform.hap.Characteristic.TargetHeatingCoolingState;
    if (!this.isOn()) return C.OFF;
    const mode = workMode(this.state.t_work_mode);
    if (mode === 1) return C.HEAT;
    if (mode === 2) return C.COOL;
    return C.AUTO;
  }

  currentMode() {
    const C = this.platform.hap.Characteristic.CurrentHeatingCoolingState;
    if (!this.isOn()) return C.OFF;
    const mode = workMode(this.state.t_work_mode);
    if (mode === 1) return C.HEAT;
    if (mode === 2) return C.COOL;
    if (mode === 0 || mode === 3) return C.IDLE;
    const current = Number(this.state.f_temp_in);
    const target = Number(this.state.t_temp);
    if (Number.isFinite(current) && Number.isFinite(target) && current > target) return C.COOL;
    return C.HEAT;
  }
}

function fanSpeedPercent(value) {
  const values = { 0: 0, 5: 20, 6: 40, 7: 60, 8: 80, 9: 100 };
  return values[Number(value)] ?? 0;
}

function fanSpeedValue(value) {
  const percent = Number(value);
  if (percent < 10) return 0;
  if (percent < 30) return 5;
  if (percent < 50) return 6;
  if (percent < 70) return 7;
  if (percent < 90) return 8;
  return 9;
}

function isOn(value) {
  return value === true || value === 1 || value === '1' ||
    String(value).toUpperCase() === 'ON';
}

function workMode(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const names = { FAN: 0, HEAT: 1, COOL: 2, DRY: 3, AUTO: 4 };
  return names[String(value).toUpperCase()];
}

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

module.exports = { HisenseAccessory };
