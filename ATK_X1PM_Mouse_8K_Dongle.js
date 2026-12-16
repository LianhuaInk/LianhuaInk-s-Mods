/* global device, battery, LightingMode, forcedColor */
export function Name() { return "ATK Mouse 8K Dongle"; }
export function Version() { return "1.4.0"; }
export function VendorId() { return 0x373b; }
export function ProductId() { return 0x101b; }
export function Publisher() { return "Local"; }
export function Type() { return "Hid"; }
export function DeviceType() { return "mouse"; }
export function Size() { return [1, 1]; }
export function DefaultPosition() { return [30, 30]; }
export function DefaultScale() { return 8; }
// One canvas sample drives the receiver lighting mode's shared RGB value.
export function LedNames() { return ["Receiver RGB Zone"]; }
export function LedPositions() { return [[0, 0]]; }
export function ImageUrl() { return "https://cdn.atk.pro/hub-cloud/images/03d7841cd7a7f04f06044fb09fe9445a.png"; }

export function Validate(endpoint) {
    // FF02 carries lighting reports. The hub discovers the dongle on FF04.
    const usagePage = endpoint.usage_page ?? endpoint.usagePage;
    return endpoint.interface === 1 && usagePage === 0xff02 && endpoint.usage === 2;
}

// Defaults captured from the paired ATK X1 PRO MAX through the receiver.
const DEVICE_DEFAULTS = {
    atkDpiStage: "档位 3", atkRate: "1000 Hz", atkSensor: "竞技增强", atkMotionSync: "开启",
    atkLine: "开启", atkRipple: "开启", atkFar: "关闭", atkDebounce: "2 ms",
    atkLod: "2 mm", atkRotation: "开启", atkAngle: 1,
};
const TOGGLE_OPTIONS = { "关闭": 0, "开启": 1 };
const DPI_DEFAULTS = [400, 600, 800, 1000, 1200];
const DPI_MIN = 50;
const DPI_MAX = 20000;
const DPI_STEP = 50;
const DPI_STAGE_OPTIONS = Object.fromEntries(DPI_DEFAULTS.map((_, index) => [`档位 ${index + 1}`, index]));
const RATE_OPTIONS = { "125 Hz": 8, "250 Hz": 4, "500 Hz": 2, "1000 Hz": 1, "2000 Hz": 16, "4000 Hz": 32, "8000 Hz": 64 };
const DEBOUNCE_OPTIONS = Object.fromEntries([0, 1, 2, 4, 8, 15, 20].map(ms => [`${ms} ms`, ms]));
const SENSOR_OPTIONS = { "基础": 0, "竞技": 1, "竞技增强": 2 };
const LOD_OPTIONS = { "0.7 mm": 3, "1 mm": 1, "2 mm": 2 };

function mouseOption(property, label, options) {
    return { property, group: "鼠标设置", label, type: "combobox", values: Object.keys(options), default: DEVICE_DEFAULTS[property] };
}

const FIRMWARE_LIGHT_MODES = {
    "关闭灯光": 0,
    "彩色流动": 1,
    "单色呼吸": 2,
    "单色常亮": 3,
    "霓虹": 4,
    "混彩呼吸": 5,
    "炫彩长亮": 6,
};

export function ControllableParameters() {
    return [
        { property: "LightingMode", group: "lighting", label: "灯光模式",
            type: "combobox", values: ["Canvas", "Forced", ...Object.keys(FIRMWARE_LIGHT_MODES)], default: "Canvas" },
        { property: "forcedColor", group: "lighting", label: "指定颜色",
            type: "color", default: "#FF0050" },
        mouseOption("atkDpiStage", "当前 DPI 档位", DPI_STAGE_OPTIONS),
        ...DPI_DEFAULTS.map((value, index) => ({
            property: `atkDpi${index + 1}`, group: "鼠标设置", label: `DPI 档位 ${index + 1}`,
            type: "number", min: DPI_MIN, max: DPI_MAX, step: DPI_STEP, default: value, live: false,
        })),
        mouseOption("atkRate", "回报率", RATE_OPTIONS),
        mouseOption("atkSensor", "传感器采样率", SENSOR_OPTIONS),
        mouseOption("atkMotionSync", "移动同步", TOGGLE_OPTIONS),
        mouseOption("atkLine", "直线修正", TOGGLE_OPTIONS),
        mouseOption("atkRipple", "波纹修正", TOGGLE_OPTIONS),
        mouseOption("atkFar", "超远距离模式", TOGGLE_OPTIONS),
        mouseOption("atkDebounce", "按键防抖延迟", DEBOUNCE_OPTIONS),
        mouseOption("atkLod", "LOD 静默高度", LOD_OPTIONS),
        mouseOption("atkRotation", "传感器旋转", TOGGLE_OPTIONS),
        { property: "atkAngle", group: "鼠标设置", label: "传感器角度（°）", type: "number",
            min: -30, max: 30, step: 1, default: DEVICE_DEFAULTS.atkAngle, live: false },
    ];
}

const REPORT_ID = 8;
const REPORT_SIZE = 17;
const GET_MOUSE_ONLINE = 0x03;
const GET_BATTERY = 0x04;
const SET_EEPROM = 0x07;
const GET_EEPROM = 0x08;
const GET_MOUSE_ID = 0x10;
const SET_FAR = 0x16;
const GET_FAR = 0x17;
const CONFIG_ADDRESS = 0;
const LOD_ADDRESS = 10;
const DPI_BASE_ADDRESS = 12;
const FILTER_ADDRESS = 169;
const SENSOR_ADDRESS = 181;
const ANGLE_ADDRESS = 189;
const SETTINGS_DEBOUNCE_MS = 450;
const SETTINGS_RETRY_MS = 3000;
let settingsJobs;
const GET_LIGHT = 0x19;
const SET_LIGHT = 0x18;
const SOLID = 3;
const UPDATE_INTERVAL_MS = 250;
const LIGHT_RETRY_MS = 1000;
const BATTERY_INTERVAL_MS = 30_000;
const BATTERY_STATE = { unknown: 0, draining: 1, charging: 2, fullCharging: 3, full: 4 };
let nextBatteryPoll;
let batteryEnabled = false;
let original;
let lastApplied;
let nextUpdate;
let failedUpdates;
let lightingChanged;

function checksum(bytes) {
    return (0x55 - bytes.slice(0, 16).reduce((sum, byte) => sum + byte, 0)) & 0xff;
}

function command(opcode, settings, minimumLength = 10, address = 0, length = settings ? 10 : 0) {
    const report = new Array(REPORT_SIZE).fill(0);
    report[0] = REPORT_ID;
    report[1] = opcode;
    report[3] = address >> 8;
    report[4] = address & 255;
    report[5] = length;
    if (settings) {
        for (let i = 0; i < settings.length; i++) report[6 + i] = settings[i];
    }
    report[16] = checksum(report);

    if (device.write(report, REPORT_SIZE) === -1) return null;
    for (let attempt = 0; attempt < 3; attempt++) {
        const response = device.read([REPORT_ID], REPORT_SIZE, 20);
        if (!response || response.length < REPORT_SIZE) continue;
        const bytes = Array.from(response);
        if (bytes[0] !== REPORT_ID || bytes[1] !== opcode || bytes[3] !== report[3] ||
            bytes[4] !== report[4] || bytes[16] !== checksum(bytes)) continue;
        if (bytes[2] !== 0 || bytes[5] < minimumLength || bytes[5] > 10) return null;
        return bytes.slice(6, 6 + bytes[5]);
    }
    return null;
}

function readBlock(address, length) {
    const bytes = command(GET_EEPROM, null, length, address, length);
    if (!bytes || bytes.length !== length) throw new Error("读取鼠标设置失败");
    return bytes;
}

function sameBytes(a, b) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function validCrc(bytes) {
    return (bytes.reduce((sum, byte) => sum + byte, 0) & 255) === 0x55;
}

function changeBlock(address, length, changes, recordSize = 2, originalBlock = readBlock(address, length)) {
    for (let start = 0; start < length; start += recordSize) {
        if (!validCrc(originalBlock.slice(start, start + recordSize))) throw new Error("鼠标设置校验失败");
    }
    const updated = originalBlock.slice();
    for (const [offset, values] of changes) {
        updated.splice(offset, recordSize, ...values, (0x55 - values.reduce((sum, byte) => sum + byte, 0)) & 255);
    }
    if (sameBytes(originalBlock, updated)) return;
    command(SET_EEPROM, updated, 0, address, length);
    if (!sameBytes(readBlock(address, length), updated)) throw new Error("鼠标设置写入回读不一致");
}

function parseDpi(value) {
    const dpi = Number(value);
    return Number.isInteger(dpi) && dpi >= DPI_MIN && dpi <= DPI_MAX && dpi % DPI_STEP === 0 ? dpi : undefined;
}

function setDpiStages(stages, selectedStage) {
    const config = readBlock(CONFIG_ADDRESS, 10);
    const [enabled, active] = [config[2], config[4]];
    if (!validCrc(config.slice(2, 4)) || !validCrc(config.slice(4, 6)) ||
        enabled < 1 || enabled > 8 || active >= enabled) throw new Error("当前 DPI 档位无效");

    let requiredStages = enabled;
    for (let first = 0; first < stages.length; first += 2) {
        const changes = [];
        for (let slot = first; slot < Math.min(first + 2, stages.length); slot++) {
            const dpi = stages[slot];
            if (dpi === undefined) continue;
            requiredStages = Math.max(requiredStages, slot + 1);
            // PAW3950 encodes 50 DPI steps in the ten-bit X and Y fields.
            const raw = dpi / DPI_STEP - 1;
            const high = raw >> 8;
            changes.push([(slot - first) * 4, [raw & 255, raw & 255, (high << 6) | (high << 2)]]);
        }
        if (changes.length) changeBlock(DPI_BASE_ADDRESS + first * 4, 8, changes, 4);
    }

    const nextStage = selectedStage ?? active;
    const nextCount = Math.max(requiredStages, nextStage + 1);
    if (nextStage !== active || nextCount !== enabled) {
        changeBlock(CONFIG_ADDRESS, 10, [[2, [nextCount]], [4, [nextStage]]]);
    }
}

function setFarDistance(value) {
    const state = command(GET_FAR, null, 1);
    if (!state || (state[0] !== 0 && state[0] !== 1)) throw new Error("读取超远距离模式失败");
    if (state[0] === value) return;
    command(SET_FAR, [value], 0);
    const confirmed = command(GET_FAR, null, 1);
    if (!confirmed || confirmed[0] !== value) throw new Error("超远距离模式写入回读不一致");
}

function selected(options, name) {
    return Object.prototype.hasOwnProperty.call(options, name) ? options[name] : undefined;
}

function runSettings(now) {
    const stages = [
        typeof atkDpi1 === "undefined" ? DPI_DEFAULTS[0] : parseDpi(atkDpi1),
        typeof atkDpi2 === "undefined" ? DPI_DEFAULTS[1] : parseDpi(atkDpi2),
        typeof atkDpi3 === "undefined" ? DPI_DEFAULTS[2] : parseDpi(atkDpi3),
        typeof atkDpi4 === "undefined" ? DPI_DEFAULTS[3] : parseDpi(atkDpi4),
        typeof atkDpi5 === "undefined" ? DPI_DEFAULTS[4] : parseDpi(atkDpi5),
    ];
    const dpiStage = selected(DPI_STAGE_OPTIONS, typeof atkDpiStage === "undefined" ? undefined : atkDpiStage);
    const dpiSettings = [...stages, dpiStage];
    const rate = selected(RATE_OPTIONS, typeof atkRate === "undefined" ? undefined : atkRate);
    const sensor = selected(SENSOR_OPTIONS, typeof atkSensor === "undefined" ? undefined : atkSensor);
    const motionSync = selected(TOGGLE_OPTIONS, typeof atkMotionSync === "undefined" ? undefined : atkMotionSync);
    const line = selected(TOGGLE_OPTIONS, typeof atkLine === "undefined" ? undefined : atkLine);
    const ripple = selected(TOGGLE_OPTIONS, typeof atkRipple === "undefined" ? undefined : atkRipple);
    const far = selected(TOGGLE_OPTIONS, typeof atkFar === "undefined" ? undefined : atkFar);
    const debounce = selected(DEBOUNCE_OPTIONS, typeof atkDebounce === "undefined" ? undefined : atkDebounce);
    const lod = selected(LOD_OPTIONS, typeof atkLod === "undefined" ? undefined : atkLod);
    const rotation = selected(TOGGLE_OPTIONS, typeof atkRotation === "undefined" ? undefined : atkRotation);
    const degrees = typeof atkAngle === "undefined" ? 0 : Number(atkAngle);
    const angle = rotation === 1 && Number.isInteger(degrees) && degrees >= -30 && degrees <= 30 ? degrees & 255 : undefined;
    const filters = [debounce, motionSync, undefined, line, ripple];
    const angleFields = [angle, rotation];
    const changes = values => values.flatMap((value, index) => value === undefined ? [] : [[index * 2, [value]]]);
    const jobs = [
        ["DPI", dpiSettings, deltas => setDpiStages(deltas.slice(0, 5), deltas[5])],
        ["回报率", [rate], ([value]) => changeBlock(CONFIG_ADDRESS, 10, [[0, [value]]])],
        ["传感器采样率", [sensor], ([value]) => changeBlock(SENSOR_ADDRESS, 6, [[4, [value]]])],
        ["传感器修正与防抖", filters, deltas => changeBlock(FILTER_ADDRESS, 10, changes(deltas))],
        ["超远距离模式", [far], ([value]) => setFarDistance(value)],
        ["LOD", [lod], ([value]) => changeBlock(LOD_ADDRESS, 2, [[0, [value]]])],
        ["传感器旋转", angleFields, deltas => changeBlock(ANGLE_ADDRESS, 4, changes(deltas))],
    ];
    for (const [label, values, apply] of jobs) {
        const key = JSON.stringify(values);
        let job = settingsJobs[label];
        if (!job) {
            // Saved host parameters are the UI baseline, not new write requests.
            job = { key, baseline: values, done: true };
            settingsJobs[label] = job;
            continue;
        }
        const deltas = values.map((value, index) => value === job.baseline[index] ? undefined : value);
        if (job.key !== key) {
            Object.assign(job, { key, due: now + SETTINGS_DEBOUNCE_MS,
                done: !deltas.some(value => value !== undefined), attempts: 0 });
        }
        if (job.done || now < job.due) continue;
        job.due = now + SETTINGS_RETRY_MS;
        const online = command(GET_MOUSE_ONLINE, null, 1);
        if (!online || online[0] !== 1) return;
        const id = command(GET_MOUSE_ID, null, 2);
        if (!id) return;
        // USB PID identifies the receiver. CID/MID identifies the paired mouse and its EEPROM layout.
        if (id[0] !== 2 || id[1] !== 39) {
            device.log("鼠标设置仅对已验证的 ATK X1 PRO MAX 启用。");
            job.done = true;
            return;
        }
        try {
            apply(deltas);
            job.baseline = values;
            job.done = true;
        } catch (error) {
            job.attempts++;
            if (job.attempts === 3) {
                device.log(`${label}未能确认应用：${error.message}`);
                job.done = true;
            }
        }
        return;
    }
}

function pollBattery(now) {
    if (!batteryEnabled || now < nextBatteryPoll) return;
    nextBatteryPoll = now + BATTERY_INTERVAL_MS;

    const online = command(GET_MOUSE_ONLINE, null, 1);
    const status = online && online[0] === 1 ? command(GET_BATTERY, null, 2) : null;
    if (!status || status[0] > 100) {
        battery.setBatteryState(BATTERY_STATE.unknown);
        return;
    }

    const [level, charging] = status;
    battery.setBatteryLevel(level);
    if (charging === 1) {
        battery.setBatteryState(level === 100 ? BATTERY_STATE.fullCharging : BATTERY_STATE.charging);
    } else if (charging === 0) {
        battery.setBatteryState(level === 100 ? BATTERY_STATE.full : BATTERY_STATE.draining);
    } else {
        battery.setBatteryState(BATTERY_STATE.unknown);
    }
}

export function Initialize() {
    settingsJobs = Object.create(null);
    original = command(GET_LIGHT)?.slice(0, 7);
    lastApplied = null;
    nextUpdate = 0;
    failedUpdates = 0;
    lightingChanged = false;
    nextBatteryPoll = 0;
    batteryEnabled = typeof device.addFeature === "function" &&
        typeof battery !== "undefined" && typeof battery?.setBatteryLevel === "function" &&
        typeof battery.setBatteryState === "function";
    if (batteryEnabled) {
        device.addFeature("battery");
        pollBattery(Date.now());
    }
}

function configuredColor() {
    const hex = typeof forcedColor === "string" && /^#?[\da-f]{6}$/i.test(forcedColor)
        ? forcedColor.replace(/^#/, "") : "FF0050";
    return hex.match(/../g).map(part => parseInt(part, 16));
}

function renderLighting(now) {
    if (now < nextUpdate) return;
    if (!original) {
        original = command(GET_LIGHT)?.slice(0, 7);
        if (!original) {
            nextUpdate = now + LIGHT_RETRY_MS;
            return;
        }
    }

    const selection = typeof LightingMode === "undefined" ? "Canvas" : LightingMode;
    const firmwareMode = selected(FIRMWARE_LIGHT_MODES, selection);
    let settings;
    if (firmwareMode !== undefined) {
        settings = [firmwareMode, ...original.slice(1)];
    } else {
        const color = selection === "Forced" ? configuredColor() : device.color(0, 0);
        if (!color || color.length < 3) return;
        const rgb = Array.from(color).slice(0, 3).map(value =>
            Math.round(Math.min(255, Math.max(0, Number(value) || 0))));
        settings = [SOLID, ...rgb, original[4], 9, original[6]];
    }
    if (firmwareMode === 2 || firmwareMode === 3) settings.splice(1, 3, ...configuredColor());
    if (lastApplied && sameBytes(lastApplied, settings)) return;

    nextUpdate = now + UPDATE_INTERVAL_MS;
    lightingChanged = true;
    if (command(SET_LIGHT, settings)) {
        lastApplied = settings;
        failedUpdates = 0;
    } else {
        lastApplied = null;
        if (++failedUpdates >= 3) nextUpdate = now + LIGHT_RETRY_MS;
    }
}

export function Render() {
    const now = Date.now();
    renderLighting(now);
    pollBattery(now);
    runSettings(now);
}

export function Shutdown() {
    if (original && lightingChanged) command(SET_LIGHT, original);
    original = null;
    if (batteryEnabled) battery.setBatteryState(BATTERY_STATE.unknown);
    batteryEnabled = false;
}
