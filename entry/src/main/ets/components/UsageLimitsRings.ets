import type { UsageLimitsCardWindow } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import { AgentBubble } from './AgentMark';

export function usageLimitsColor(window: UsageLimitsCardWindow, palette: ThemePalette): string {
  return window.level === 'bad' ? palette.limitBad : window.level === 'warn' ? palette.limitWarn : palette.limitOk;
}

@Component
export struct UsageLimitsRings {
  @Prop windows: UsageLimitsCardWindow[] = [];
  @Prop palette: ThemePalette;
  @Prop ringSize: number = 50;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop isDark: boolean = false;

  private step(): number {
    const center = this.agentId ? 28 : 6;
    return Math.min(this.ringSize > 60 ? 15 : 7, (this.ringSize - center) / (2 * Math.max(1, this.windows.length)));
  }

  private window(id: string): UsageLimitsCardWindow | undefined {
    return this.windows.find(window => window.limit.window === id);
  }

  private value(id: string): number {
    const window = this.window(id);
    return window?.reached ? 100 : Math.min(100, Math.max(0, window?.percent ?? 0));
  }

  private ringTint(id: string): string {
    const window = this.window(id);
    return window ? usageLimitsColor(window, this.palette) : this.palette.ringTrack;
  }

  private diameter(id: string): number {
    return this.ringSize - 2 * this.windows.findIndex(window => window.limit.window === id) * this.step();
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.windows.length === 0) {
        Circle().width(this.ringSize - 5).height(this.ringSize - 5).fill(Color.Transparent)
          .stroke(this.palette.ringTrack).strokeWidth(4);
      }
      ForEach(this.windows.map((window: UsageLimitsCardWindow): string => window.limit.window), (id: string) => {
        Progress({ value: this.value(id), total: 100, type: ProgressType.Ring })
          .width(this.diameter(id)).height(this.diameter(id))
          .color(this.ringTint(id)).backgroundColor(this.palette.ringTrack)
          .style({ strokeWidth: Math.min(this.ringSize <= 20 ? 2 : this.ringSize <= 60 ? 4.5 : 11, this.step() * 0.68),
            enableSmoothEffect: false })
          .accessibilityLevel('no');
      }, (id: string): string => id);
      if (this.agentId) {
        AgentBubble({ agentId: this.agentId, agentName: this.agentName, isDark: this.isDark,
          ink: this.palette.ink, bubbleColor: this.palette.card, bubbleSize: 28 });
      }
    }
    .width(this.ringSize).height(this.ringSize).accessibilityLevel('no-hide-descendants');
  }
}
