// Page-only state: the mouse mode of the pictures, the silhouette view, and short messages.

/** The mouse modes (dropdown above the pictures). */
export type MouseMode = "select" | "center" | "silhouette" | "area";

export const MOUSE_MODES: { id: MouseMode; label: string }[] = [
  { id: "select", label: "Pick the target" },
  { id: "center", label: "Center there" },
  { id: "silhouette", label: "Move silhouette" },
  { id: "area", label: "Edit areas" },
];

/** The Status badge texts. */
export const STATE_TEXT: Record<string, string> = {
  idle: "Off", no_target: "No target", searching: "Searching", tracking: "Tracking",
  angle_fixed: "Fixed shot", lost: "Target lost", no_video: "No video",
};

class UiState {
  mouseMode = $state<MouseMode>("select");
  silhouette = $state(false); // Show silhouette: never saved
  message = $state("");
  private timer: ReturnType<typeof setTimeout> | null = null;

  notify(message: string): void {
    this.message = message;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => (this.message = ""), 4000);
  }
}

export const ui = new UiState();
