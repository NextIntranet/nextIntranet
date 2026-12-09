export const IBOM_EVENT_TYPES = {
  HOVER: 'ibom.hover',
  HIGHLIGHT: 'ibom.highlight',
  CHECKBOX: 'ibom.checkbox',
  SOURCED: 'ibom.sourced',
  BARCODE: 'ibom.barcode',
  SYNC: 'ibom.sync',
  READY: 'ibom.ready',
  REQUEST_STATE: 'ibom.request_state',
  GROUPING: 'ibom.grouping',
  /** Release a pin set by a highlight/barcode with `pin: true` (either side may send it). */
  UNPIN: 'ibom.unpin',
  /** iBOM → NI: how the loaded board differs from this BOM (sent on load and on change). */
  VALIDATION: 'ibom.validation',
} as const;

export type IbomEventType = (typeof IBOM_EVENT_TYPES)[keyof typeof IBOM_EVENT_TYPES];

export interface IbomHoverPayload {
  /** BOM the event is about; receivers with another BOM open ignore it. */
  templateId?: string;
  refs: [string, number][] | null;
  net: string | null;
  rowid: string;
}

export interface IbomHighlightPayload {
  /** BOM the event is about; receivers with another BOM open ignore it. */
  templateId?: string;
  ref: string;
  /** Lock iBOM on this ref: mouse hover and foreign highlights no longer move it until unpinned. */
  pin?: boolean;
}

export interface IbomCheckboxPayload {
  checkbox: string;
  refs: [string, number][];
  state: 'checked' | 'unchecked';
  templateId: string;
}

export interface IbomSourcedPayload {
  /** BOM the event is about; receivers with another BOM open ignore it. */
  templateId?: string;
  checkbox: string;
  ref: string;
  state: boolean;
}

export interface IbomBarcodePayload {
  /** BOM the event is about; receivers with another BOM open ignore it. */
  templateId?: string;
  ref: string;
  autoCheck: boolean;
  checkbox?: string;
  pin?: boolean;
}

export interface IbomSyncPayload {
  /** BOM the event is about; receivers with another BOM open ignore it. */
  templateId?: string;
  checkbox: string;
  refs: Record<string, boolean>;
}

/** Differences between the board in the iBOM file and the BOM lines in NextIntranet. */
export interface IbomValidationPayload {
  templateId?: string;
  count: number;
  /** In the board's BOM, no BOM line here. */
  missingInNi: string[];
  /** Fitted here, no such footprint on the board. */
  missingOnBoard: string[];
  /** In the board's BOM, DNP/excluded here. */
  excludedInNi: string[];
  /** Fitted here, DNP/excluded in the iBOM. */
  notFittedOnBoard: string[];
  /** Both have it with a different value. */
  valueMismatch: { ref: string; board: string; ni: string }[];
}

export interface IbomReadyPayload {
  templateId: string;
  footprints: { index: number; ref: string; layer: string }[];
}

/**
 * One designator's worth of grouping data for the iBOM page. The bridge merges
 * these by `ref` and rebuilds the BOM rows so they mirror our BOM lines instead
 * of the generator's Value+Footprint+UST_ID merge.
 */
export interface IbomGroupingItem {
  ref: string;
  line_id: string;
  part: string;
  stock?: number | null;
  needed?: number | null;
  shortage?: boolean | null;
  location?: string | null;
}

export interface IbomGroupingPayload {
  templateId: string;
  generated?: string;
  /** True for an incremental merge; a full push (the default) replaces the map. */
  patch?: boolean;
  items: IbomGroupingItem[];
}

export interface IbomStateLine {
  id: string;
  refs: string[];
  value: string;
  footprint: string;
  sourced_total: number;
  placed_total: number;
  qty_per_board: number;
  dnp: boolean;
  exclude_from_bom: boolean;
  component_id: string | null;
  component_name: string | null;
  /** Present only when the endpoint is called with `?stock=1`. */
  in_stock?: number;
  needed_total?: number;
  shortage?: boolean;
  total_in_home?: number | null;
  location?: string | null;
}

export interface IbomStateResponse {
  template_id: string;
  qty_planned: number;
  generated?: string;
  components: IbomStateLine[];
}
