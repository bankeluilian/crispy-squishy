export type SquishySeries = 'dessert' | 'wax-jelly';

export type SquishyShapeKind =
  | 'magnum'
  | 'tanghulu'
  | 'puff'
  | 'cat-paw'
  | 'bear'
  | 'star-orb';

export type ToolMode = 'knead' | 'poke' | 'pinch' | 'peel';

export type ShellThickness = 'thin' | 'medium' | 'thick';

export type CoreFeel = 'slow-foam' | 'bouncy-jelly' | 'lava-goo';

export type AudioMaterialProfile =
  | 'chocolate'
  | 'crystal-sugar'
  | 'cookie-crust'
  | 'pastel-wax';

export type ToppingKind =
  | 'almond-nibs'
  | 'sugar-crystals'
  | 'matcha-drizzle'
  | 'star-glitter'
  | 'pearl-sprinkles'
  | 'berry-flakes';

export type InnerMotifKind =
  | 'vanilla-swirl'
  | 'strawberry-seeds'
  | 'matcha-cream'
  | 'paw-pads'
  | 'gummy-glitter'
  | 'grape-bubbles';

export interface ShellConfig {
  baseColor: string;
  secondaryColor: string;
  highlightColor: string;
  edgeColor: string;
  crackLineColor: string;
  opacity: number;
  glossiness: number;
  brittleness: number;
  shardCount: number;
  toppingType: ToppingKind;
  toppingColors: string[];
  audioProfile: AudioMaterialProfile;
}

export interface CoreConfig {
  primaryColor: string;
  secondaryColor: string;
  subsurfaceColor: string;
  translucency: number;
  oozeColor: string | null;
  oozeHighlightColor: string;
  innerMotif: InnerMotifKind;
  motifColors: string[];
}

export interface MatTheme {
  bgFrom: string;
  bgTo: string;
  matColor: string;
  matBorder: string;
  accentColor: string;
}

export interface SquishyPreset {
  id: string;
  name: string;
  tag: string;
  subtitle: string;
  series: SquishySeries;
  shape: SquishyShapeKind;
  defaultCoreFeel: CoreFeel;
  defaultThickness: ShellThickness;
  shell: ShellConfig;
  core: CoreConfig;
  matTheme: MatTheme;
}

export interface SimulationStats {
  crackPercent: number;
  detachedCount: number;
  totalShards: number;
  crackEvents: number;
  peakForce: number;
  oozeAmount: number;
}
