export declare const LIMITS: {
  readonly maxLoopMs: number;
  readonly maxBytes: number;
};

export declare const TITLE: string;
export declare const TRANSCRIPT_TITLE: string;
export declare const EDITOR_TITLE: string;
export declare const TOUR_TITLE: string;

export declare const SURFACES: readonly string[];

export interface FocusRule {
  readonly contains?: string;
  readonly lines?: readonly [number, number];
}

export interface TourFrame {
  readonly label: string;
  readonly ms: number;
  readonly key: string;
  readonly surface: string;
  readonly action: string;
  readonly result: string;
  readonly mark: string;
  readonly focus?: FocusRule;
  readonly spotlight?: boolean;
  readonly hint?: string;
}

export interface GifSpec {
  readonly out: string;
  readonly fixture: boolean;
  readonly minLoopMs: number;
  readonly targetLoopMs: number;
  readonly frames: readonly TourFrame[];
}

export interface StillSpec {
  readonly frame: string;
  readonly out: string;
  readonly title: string;
  readonly fixture: boolean;
  readonly visual?: boolean;
}

export declare const GIFS: readonly GifSpec[];
export declare const TOUR: readonly TourFrame[];
export declare const STILLS: readonly StillSpec[];
export declare function stillByFrame(frame: string): StillSpec;
