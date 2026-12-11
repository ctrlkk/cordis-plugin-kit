import { defaultRangeExtractor, type Range, useWindowVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import css from "../style.module.css?plugin";

interface VirtualRowsProps<T> {
  items: readonly T[];
  itemKey: (item: T) => string | number;
  estimateSize: (item: T) => number;
  renderItem: (item: T) => ReactNode;
  label: string;
  initialIndex?: number;
}

export function VirtualRows<T>({
  items,
  itemKey,
  estimateSize,
  renderItem,
  label,
  initialIndex = -1,
}: VirtualRowsProps<T>) {
  const listRef = useRef<HTMLUListElement>(null);
  const [scrollMargin, setScrollMargin] = useState<number | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | number | null>(null);
  const restoreIndex = useRef(initialIndex);

  // 列表沿用宿主页面的滚动；页头、提示和筛选栏的高度变化会移动列表起点。
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measureOffset = () => {
      setScrollMargin(Math.round(list.getBoundingClientRect().top + window.scrollY));
    };
    measureOffset();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureOffset);
    });
    for (let node: HTMLElement | null = list; node; node = node.parentElement) observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const focusedIndex = useMemo(
    () => (focusedKey === null ? -1 : items.findIndex((item) => itemKey(item) === focusedKey)),
    [focusedKey, itemKey, items],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      // 保留焦点所在行，避免滚动时卸载正在使用的按钮、链接或折叠块。
      if (focusedIndex < 0 || indexes.includes(focusedIndex)) return indexes;
      return [...indexes, focusedIndex].sort((a, b) => a - b);
    },
    [focusedIndex],
  );
  // 虚拟化器只会访问 count 范围内的下标。
  const getItemKey = useCallback((index: number) => itemKey(items[index]!), [itemKey, items]);
  const virtualizer = useWindowVirtualizer<HTMLLIElement>({
    count: items.length,
    getItemKey,
    estimateSize: (index) => estimateSize(items[index]!),
    scrollMargin: scrollMargin ?? 0,
    overscan: 6,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
  });

  useLayoutEffect(() => {
    if (scrollMargin === null || restoreIndex.current < 0) return;
    virtualizer.scrollToIndex(restoreIndex.current);
    restoreIndex.current = -1;
  }, [scrollMargin, virtualizer]);

  return (
    <ul ref={listRef} className={css.virtualList} aria-label={label} style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => (
        <li
          key={row.key}
          ref={virtualizer.measureElement}
          className={css.virtualRow}
          data-index={row.index}
          aria-posinset={row.index + 1}
          aria-setsize={items.length}
          style={{ top: row.start - (scrollMargin ?? 0) }}
          onFocus={() => setFocusedKey(getItemKey(row.index))}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedKey(null);
          }}
        >
          {renderItem(items[row.index]!)}
        </li>
      ))}
    </ul>
  );
}
