import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ApiError, errorMessage } from "../api/client";
import { useToast } from "../components/Toast";
import { moveVisibleOrder } from "../pages/dimensionOrder";

export type OrderDragScope = "editions" | "dimensions";

interface UseOrderDragOptions {
  rowSelectorByScope: Record<OrderDragScope, string>;
  onSave: (scope: OrderDragScope, ids: number[]) => Promise<void>;
  onReload: () => void;
  successMessage: Record<OrderDragScope, string>;
  resetKey: string;
  dataToken: unknown;
}

/** Shared pointer-capture drag, edge auto-scroll, keyboard reorder, and 409 reload logic for Settings lists. */
export function useOrderDrag({
  rowSelectorByScope,
  onSave,
  onReload,
  successMessage,
  resetKey,
  dataToken,
}: UseOrderDragOptions) {
  const toast = useToast();
  const [orderBusy, setOrderBusy] = useState(false);
  const [drag, setDrag] = useState<{ scope: OrderDragScope; id: number; over: number | null } | null>(null);
  const orderLock = useRef(false);
  const pendingOrderReload = useRef(false);
  const dragRef = useRef<{
    scope: OrderDragScope;
    pointerId: number;
    id: number;
    from: number;
    over: number | null;
    y: number;
    raf: number | null;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const handlesRef = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);

  const settleReload = () => {
    if (pendingOrderReload.current) {
      pendingOrderReload.current = false;
      orderLock.current = false;
      setOrderBusy(false);
    }
  };

  const stopAutoScroll = () => {
    const current = dragRef.current;
    if (current?.raf != null) {
      cancelAnimationFrame(current.raf);
      current.raf = null;
    }
  };

  const endDrag = () => {
    stopAutoScroll();
    dragRef.current = null;
    setDrag(null);
  };

  const targetIndexAt = (y: number, scope: OrderDragScope): number | null => {
    const list = listRef.current;
    if (!list) return null;
    const bounds = list.getBoundingClientRect();
    if (y < bounds.top || y > bounds.bottom) return null;
    const rows = Array.from(list.querySelectorAll<HTMLElement>(rowSelectorByScope[scope]));
    if (rows.length === 0) return null;
    for (let index = 0; index < rows.length; index += 1) {
      const rect = rows[index].getBoundingClientRect();
      if (y < rect.top + rect.height / 2) return index;
    }
    return rows.length - 1;
  };

  const updateTarget = () => {
    const current = dragRef.current;
    if (!current) return;
    const over = targetIndexAt(current.y, current.scope);
    if (over === current.over) return;
    current.over = over;
    setDrag({ scope: current.scope, id: current.id, over });
  };

  const autoScroll = () => {
    const current = dragRef.current;
    if (!current || current.raf != null) return;
    const step = () => {
      const active = dragRef.current;
      if (!active) return;
      let delta = 0;
      if (active.y < 48) delta = -Math.min(20, (48 - active.y) / 2 + 4);
      else if (active.y > window.innerHeight - 48) delta = Math.min(20, (active.y - (window.innerHeight - 48)) / 2 + 4);
      if (delta === 0) {
        active.raf = null;
        return;
      }
      const before = window.scrollY;
      window.scrollBy(0, delta);
      if (window.scrollY === before) {
        active.raf = null;
        return;
      }
      updateTarget();
      active.raf = requestAnimationFrame(step);
    };
    current.raf = requestAnimationFrame(step);
  };

  const saveOrder = async (scope: OrderDragScope, ids: number[], focusId?: number) => {
    if (orderLock.current) return;
    orderLock.current = true;
    setOrderBusy(true);
    try {
      await onSave(scope, ids);
      toast(successMessage[scope]);
      if (focusId != null) pendingFocus.current = `${scope}:${focusId}`;
      pendingOrderReload.current = true;
      onReload();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        toast("列表已变化，已重新加载", "error");
        pendingOrderReload.current = true;
        onReload();
        return;
      }
      orderLock.current = false;
      setOrderBusy(false);
      toast(errorMessage(caught), "error");
    }
  };

  const beginDrag = (scope: OrderDragScope, event: PointerEvent<HTMLButtonElement>, id: number, index: number) => {
    if (orderBusy || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { scope, pointerId: event.pointerId, id, from: index, over: index, y: event.clientY, raf: null };
    setDrag({ scope, id, over: index });
    autoScroll();
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.y = event.clientY;
    updateTarget();
    autoScroll();
  };

  const finishDrag = (
    event: PointerEvent<HTMLButtonElement>,
    fullIds: number[],
    visibleIds: number[],
  ) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { scope, from, over } = current;
    endDrag();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (over == null || over === from) return;
    const order = moveVisibleOrder(fullIds, visibleIds, from, over);
    if (order) void saveOrder(scope, order);
  };

  const handleOrderKey = (
    scope: OrderDragScope,
    event: KeyboardEvent<HTMLButtonElement>,
    id: number,
    index: number,
    fullIds: number[],
    visibleIds: number[],
  ) => {
    if (event.key === "Escape" && dragRef.current) {
      event.preventDefault();
      endDrag();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (orderBusy) return;
    const to = event.key === "ArrowUp" ? index - 1 : index + 1;
    if (to < 0 || to >= visibleIds.length) return;
    const order = moveVisibleOrder(fullIds, visibleIds, index, to);
    if (order) void saveOrder(scope, order, id);
  };

  const bindHandle = (scope: OrderDragScope, id: number) => (node: HTMLButtonElement | null) => {
    if (node) handlesRef.current.set(`${scope}:${id}`, node);
    else handlesRef.current.delete(`${scope}:${id}`);
  };

  useEffect(() => {
    if (dragRef.current) endDrag();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  useEffect(() => {
    if (!dataToken) return;
    settleReload();
    const key = pendingFocus.current;
    if (!key) return;
    handlesRef.current.get(key)?.focus();
    pendingFocus.current = null;
  }, [dataToken]);

  useEffect(
    () => () => {
      const current = dragRef.current;
      if (current?.raf != null) cancelAnimationFrame(current.raf);
      dragRef.current = null;
    },
    [],
  );

  return {
    listRef,
    drag,
    orderBusy,
    settleReload,
    bindHandle,
    beginDrag,
    moveDrag,
    finishDrag,
    endDrag,
    handleOrderKey,
  };
}
