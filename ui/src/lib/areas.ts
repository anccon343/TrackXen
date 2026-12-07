// How each kind of area looks: its colour and line style.
import type { AreaKind } from "./live.svelte";

export interface AreaStyle {
  colour: string;
  dash: number[]; // in CSS pixels; [] = solid
  label: string;
}

const FIXED = ["#f1c40f", "#2ecc71", "#3a8ee6", "#ff6fb5"]; // yellow, green, blue, pink
const EXCLUSION = ["#a569bd", "#c39bd3", "#8e44ad", "#d2b4de"];
const HALTING = ["#e040fb", "#ff4fd8", "#d81b60", "#f48fb1"];

export function areaStyle(kind: AreaKind, index = 0): AreaStyle {
  switch (kind) {
    case "range": return { colour: "#9e9e9e", dash: [], label: "Pan/tilt limits" };
    case "initial": return { colour: "#d9730d", dash: [], label: "Home position" };
    case "priority": return { colour: "#3a8ee6", dash: [8, 5], label: "Keep-in-shot area" };
    case "fixed": return { colour: FIXED[index % 4], dash: [8, 5], label: `Fixed shot ${index + 1}` };
    case "auto_select": return { colour: "#e74c3c", dash: [2, 4], label: "Pick area" };
    case "exclusion": return { colour: EXCLUSION[index % 4], dash: [2, 4], label: `Ignore ${index + 1}` };
    case "halting": return { colour: HALTING[index % 4], dash: [2, 4], label: `No tracking ${index + 1}` };
  }
}

/** Areas that can be dragged on the picture (the pan/tilt limits and home position are captured instead). */
export const EDITABLE: AreaKind[] = ["priority", "fixed", "auto_select", "exclusion", "halting"];
