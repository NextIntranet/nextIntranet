import { useCallback, useEffect, useRef, useState } from 'react';
import { getRealtimeClient, useRealtimeMessages } from '../realtime/hooks';
import { apiFetch } from '../api/client';
import type { RealtimeEvent } from '../realtime/client';
import {
  IBOM_EVENT_TYPES,
  type IbomHoverPayload,
  type IbomCheckboxPayload,
  type IbomReadyPayload,
  type IbomStateResponse,
  type IbomGroupingItem,
  type IbomGroupingPayload,
  type IbomValidationPayload,
} from './ibom-events';

export interface IbomCompletionRefs {
  sourced: Record<string, boolean>;
  placed: Record<string, boolean>;
}

/** 'top' = front (F.Cu), 'bottom' = back (B.Cu), as reported by the loaded PCB itself. */
export type IbomLayerSide = 'top' | 'bottom';

export interface UseIbomBridgeReturn {
  /** Highlight a ref in iBOM; `pin` locks iBOM on it (see `pinnedRef`). A pinned iBOM ignores unpinned highlights. */
  highlightInIbom: (ref: string, options?: { pin?: boolean }) => void;
  markSourced: (ref: string, state: boolean) => void;
  sendBarcodeScan: (ref: string, autoCheck: boolean, options?: { pin?: boolean }) => void;
  /** Release the iBOM pin. */
  unpinIbom: () => void;
  /** Ref iBOM is locked on, or null. Cleared when the operator unlocks it in iBOM too. */
  pinnedRef: string | null;
  syncIbomState: (refs?: IbomCompletionRefs) => Promise<void>;
  ibomConnected: boolean;
  highlightedRefs: string[] | null;
  /** Per-designator PCB side, read from the loaded board's own layer data (null until ready). */
  sideByRef: Record<string, IbomLayerSide> | null;
  /** How the board in the open iBOM differs from this BOM; null until an iBOM reports it. */
  validation: IbomValidationPayload | null;
}

function buildCompletionRefsFromState(state: IbomStateResponse): IbomCompletionRefs {
  const sourced: Record<string, boolean> = {};
  const placed: Record<string, boolean> = {};
  const qtyPlanned = Math.max(0, state.qty_planned || 0);

  for (const line of state.components || []) {
    const refs = Array.isArray(line.refs) ? line.refs : [];
    if (refs.length === 0) continue;

    // DNP / BOM-excluded parts are never assembled, so there is nothing left to do for them:
    // show them as done in iBOM instead of as open work.
    const notAssembled = line.dnp || line.exclude_from_bom;
    const needed = Math.max(0, (line.qty_per_board || 0) * qtyPlanned);
    const sourcedDone = notAssembled || (needed > 0 && (line.sourced_total || 0) >= needed);
    const placedDone = notAssembled || (needed > 0 && (line.placed_total || 0) >= needed);

    for (const ref of refs) {
      if (!ref) continue;
      sourced[ref] = sourcedDone;
      placed[ref] = placedDone;
    }
  }

  return { sourced, placed };
}

/**
 * Every station member gets every ibom.* event, whatever board it has open — so each event
 * names its BOM and the receivers drop events for another one.
 */
function withTemplate<T extends object>(payload: T, templateId: string | null): T & { templateId?: string } {
  return templateId ? { ...payload, templateId } : payload;
}

/** True when the event names a different BOM than ours (events without a BOM are old clients: accepted). */
function isForeignTemplate(payload: Record<string, unknown> | undefined, templateId: string | null): boolean {
  const eventTemplateId = payload?.templateId;
  return Boolean(templateId && typeof eventTemplateId === 'string' && eventTemplateId && eventTemplateId !== templateId);
}

function emitIbomSync(refs: IbomCompletionRefs, templateId: string): void {
  const client = getRealtimeClient();
  client.emit({
    type: IBOM_EVENT_TYPES.SYNC,
    payload: withTemplate({ checkbox: 'Sourced', refs: refs.sourced }, templateId),
  });
  client.emit({
    type: IBOM_EVENT_TYPES.SYNC,
    payload: withTemplate({ checkbox: 'Placed', refs: refs.placed }, templateId),
  });
}

/** Flatten BOM lines into one grouping item per designator. */
function buildGroupingItems(state: IbomStateResponse): IbomGroupingItem[] {
  const items: IbomGroupingItem[] = [];
  for (const line of state.components || []) {
    for (const ref of Array.isArray(line.refs) ? line.refs : []) {
      if (!ref) continue;
      items.push({
        ref,
        line_id: line.id,
        part: line.component_name || '',
        stock: line.in_stock ?? null,
        needed: line.needed_total ?? null,
        shortage: line.shortage ?? null,
        location: line.location ?? null,
      });
    }
  }
  return items;
}

function emitIbomGrouping(templateId: string, state: IbomStateResponse): void {
  getRealtimeClient().emit({
    type: IBOM_EVENT_TYPES.GROUPING,
    payload: {
      templateId,
      generated: state.generated,
      items: buildGroupingItems(state),
    } satisfies IbomGroupingPayload,
  });
}

export function useIbomBridge(templateId: string | null): UseIbomBridgeReturn {
  const [ibomConnected, setIbomConnected] = useState(false);
  const [highlightedRefs, setHighlightedRefs] = useState<string[] | null>(null);
  const [sideByRef, setSideByRef] = useState<Record<string, IbomLayerSide> | null>(null);
  const [pinnedRef, setPinnedRef] = useState<string | null>(null);
  const [validation, setValidation] = useState<IbomValidationPayload | null>(null);
  const templateIdRef = useRef(templateId);
  templateIdRef.current = templateId;
  const syncInFlightRef = useRef(false);
  /** Timestamp until which ibom.hover echoes should be suppressed (after we send ibom.highlight). */
  const suppressHoverUntilRef = useRef<number>(0);

  const syncIbomState = useCallback(async (refs?: IbomCompletionRefs) => {
    const tid = templateIdRef.current;
    if (!tid) return;
    if (syncInFlightRef.current) return;

    syncInFlightRef.current = true;
    try {
      let completionRefs = refs;
      if (!completionRefs) {
        // ?stock=1 also carries the part/stock/location columns the iBOM page shows.
        const state = await apiFetch<IbomStateResponse>(
          `/api/v1/production/templates/${tid}/ibom-state/?stock=1`,
        );
        completionRefs = buildCompletionRefsFromState(state);
        emitIbomGrouping(tid, state);
      }
      emitIbomSync(completionRefs, tid);
    } catch (err) {
      console.error('[ibom-bridge] sync error:', err);
    } finally {
      syncInFlightRef.current = false;
    }
  }, []);

  const pushStateToIbom = useCallback(
    (refs?: IbomCompletionRefs) => {
      void syncIbomState(refs);
      window.setTimeout(() => {
        void syncIbomState(refs);
      }, 500);
      window.setTimeout(() => {
        void syncIbomState(refs);
      }, 2000);
    },
    [syncIbomState],
  );

  const handleMessage = useCallback((event: RealtimeEvent) => {
    // Ignore only messages from this tab when echoed back (other tabs and osazovák still apply)
    const senderId = (event as RealtimeEvent & { _senderId?: string })._senderId;
    if (senderId && senderId === getRealtimeClient().getSenderId()) return;

    const payload = event.payload as Record<string, unknown>;
    if (isForeignTemplate(payload, templateIdRef.current)) return;

    switch (event.type) {
      case IBOM_EVENT_TYPES.HOVER: {
        if (Date.now() < suppressHoverUntilRef.current) break;
        const hp = payload as unknown as IbomHoverPayload;
        if (hp.refs && Array.isArray(hp.refs)) {
          setHighlightedRefs(hp.refs.map((r) => r[0]));
        } else {
          setHighlightedRefs(null);
        }
        break;
      }

      case IBOM_EVENT_TYPES.CHECKBOX: {
        const cp = payload as unknown as IbomCheckboxPayload;
        const tid = templateIdRef.current;
        if (!tid) break;
        const refNames = (cp.refs || []).map((r) => r[0]);
        apiFetch(`/api/v1/production/templates/${tid}/ibom-event/`, {
          method: 'POST',
          body: JSON.stringify({
            type: 'ibom.checkbox',
            checkbox: cp.checkbox,
            refs: refNames,
            state: cp.state,
          }),
        }).catch((err) => console.error('[ibom-bridge] persist error:', err));
        break;
      }

      case IBOM_EVENT_TYPES.READY: {
        const rp = payload as unknown as IbomReadyPayload;
        const currentTemplateId = templateIdRef.current;
        if (currentTemplateId && rp.templateId && rp.templateId !== currentTemplateId) {
          break;
        }
        setIbomConnected(true);
        if (Array.isArray(rp.footprints) && rp.footprints.length > 0) {
          const nextSideByRef: Record<string, IbomLayerSide> = {};
          for (const fp of rp.footprints) {
            if (!fp.ref) continue;
            nextSideByRef[fp.ref] = fp.layer === 'B.Cu' ? 'bottom' : 'top';
          }
          setSideByRef(nextSideByRef);
        }
        pushStateToIbom();
        break;
      }

      case IBOM_EVENT_TYPES.VALIDATION: {
        const vp = payload as unknown as IbomValidationPayload;
        // Unlike other events, a result without a BOM id can't be placed: ignore it.
        if (!vp.templateId || vp.templateId !== templateIdRef.current) break;
        setValidation(vp);
        break;
      }

      case IBOM_EVENT_TYPES.UNPIN: {
        const unpinTemplateId = payload.templateId as string | undefined;
        const currentTemplateId = templateIdRef.current;
        if (currentTemplateId && unpinTemplateId && unpinTemplateId !== currentTemplateId) break;
        setPinnedRef(null);
        break;
      }

      case IBOM_EVENT_TYPES.REQUEST_STATE: {
        const requestedTemplateId = payload.templateId as string | undefined;
        const currentTemplateId = templateIdRef.current;
        if (currentTemplateId && requestedTemplateId && requestedTemplateId !== currentTemplateId) {
          break;
        }
        pushStateToIbom();
        break;
      }
    }
  }, [pushStateToIbom]);

  useRealtimeMessages(handleMessage);

  useEffect(() => {
    return () => {
      setIbomConnected(false);
      setHighlightedRefs(null);
      setSideByRef(null);
      setPinnedRef(null);
      setValidation(null);
    };
  }, [templateId]);

  const highlightInIbom = useCallback(
    (ref: string, options?: { pin?: boolean }) => {
      suppressHoverUntilRef.current = Date.now() + 300;
      const pin = Boolean(options?.pin);
      if (pin) setPinnedRef(ref);
      const client = getRealtimeClient();
      client.emit({
        type: IBOM_EVENT_TYPES.HIGHLIGHT,
        payload: withTemplate(pin ? { ref, pin } : { ref }, templateIdRef.current),
      });
    },
    [],
  );

  const unpinIbom = useCallback(() => {
    setPinnedRef(null);
    getRealtimeClient().emit({
      type: IBOM_EVENT_TYPES.UNPIN,
      payload: { templateId: templateIdRef.current },
    });
  }, []);

  const markSourced = useCallback(
    (ref: string, state: boolean) => {
      const client = getRealtimeClient();
      client.emit({
        type: IBOM_EVENT_TYPES.SOURCED,
        payload: withTemplate({ checkbox: 'Sourced', ref, state }, templateIdRef.current),
      });

      const tid = templateIdRef.current;
      if (!tid) return;
      apiFetch(`/api/v1/production/templates/${tid}/ibom-event/`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'ibom.checkbox',
          checkbox: 'Sourced',
          refs: [ref],
          state: state ? 'checked' : 'unchecked',
        }),
      }).catch((err) => console.error('[ibom-bridge] persist error:', err));
    },
    [],
  );

  const sendBarcodeScan = useCallback(
    (ref: string, autoCheck: boolean, options?: { pin?: boolean }) => {
      const client = getRealtimeClient();
      const pin = Boolean(options?.pin);
      if (pin) setPinnedRef(ref);
      client.emit({
        type: IBOM_EVENT_TYPES.BARCODE,
        payload: withTemplate(
          pin ? { ref, autoCheck, checkbox: 'Placed', pin } : { ref, autoCheck, checkbox: 'Placed' },
          templateIdRef.current,
        ),
      });

      if (autoCheck) {
        const tid = templateIdRef.current;
        if (!tid) return;
        apiFetch(`/api/v1/production/templates/${tid}/ibom-event/`, {
          method: 'POST',
          body: JSON.stringify({
            type: 'ibom.checkbox',
            checkbox: 'Placed',
            refs: [ref],
            state: 'checked',
          }),
        }).catch((err) => console.error('[ibom-bridge] persist error:', err));
      }
    },
    [],
  );

  return {
    highlightInIbom,
    markSourced,
    sendBarcodeScan,
    unpinIbom,
    pinnedRef,
    syncIbomState,
    ibomConnected,
    highlightedRefs,
    sideByRef,
    validation,
  };
}
