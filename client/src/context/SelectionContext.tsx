import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { DeleteTarget } from '@shared/types';

export function targetKey(t: Pick<DeleteTarget, 'kind' | 'ratingKey' | 'mediaId'>): string {
  return `${t.kind}:${t.ratingKey}:${t.mediaId ?? ''}`;
}

interface SelectionBreakdown {
  movies: number;
  shows: number;
  episodes: number;
  files: number;
  totalBytes: number;
}

interface SelectionContextValue {
  items: DeleteTarget[];
  selectedMap: Map<string, DeleteTarget>;
  count: number;
  breakdown: SelectionBreakdown;
  isSelected: (key: string) => boolean;
  toggle: (target: DeleteTarget) => void;
  toggleWithRange: (target: DeleteTarget, orderedTargets: DeleteTarget[], shiftKey: boolean) => void;
  selectMany: (targets: DeleteTarget[]) => void;
  deselectMany: (keys: string[]) => void;
  replaceAll: (targets: DeleteTarget[]) => void;
  clear: () => void;
  reviewOpen: boolean;
  openReview: () => void;
  closeReview: () => void;
}

const SelectionContext = createContext<SelectionContextValue | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selectedMap, setSelectedMap] = useState<Map<string, DeleteTarget>>(() => new Map());
  const [reviewOpen, setReviewOpen] = useState(false);
  const lastClickedKeyRef = useRef<string | null>(null);

  const isSelected = useCallback((key: string) => selectedMap.has(key), [selectedMap]);

  const toggle = useCallback((target: DeleteTarget) => {
    const key = targetKey(target);
    lastClickedKeyRef.current = key;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.set(key, target);
      }
      return next;
    });
  }, []);

  const toggleWithRange = useCallback(
    (target: DeleteTarget, orderedTargets: DeleteTarget[], shiftKey: boolean) => {
      const key = targetKey(target);
      const anchorKey = lastClickedKeyRef.current;

      if (shiftKey && anchorKey) {
        const startIdx = orderedTargets.findIndex((t) => targetKey(t) === anchorKey);
        const endIdx = orderedTargets.findIndex((t) => targetKey(t) === key);
        if (startIdx !== -1 && endIdx !== -1) {
          const [low, high] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          const rangeSlice = orderedTargets.slice(low, high + 1);
          setSelectedMap((prev) => {
            const next = new Map(prev);
            for (const item of rangeSlice) {
              next.set(targetKey(item), item);
            }
            return next;
          });
          lastClickedKeyRef.current = key;
          return;
        }
      }

      toggle(target);
    },
    [toggle]
  );

  const selectMany = useCallback((targets: DeleteTarget[]) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const target of targets) {
        next.set(targetKey(target), target);
      }
      return next;
    });
  }, []);

  const deselectMany = useCallback((keys: string[]) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const key of keys) {
        next.delete(key);
      }
      return next;
    });
  }, []);

  const replaceAll = useCallback((targets: DeleteTarget[]) => {
    const next = new Map<string, DeleteTarget>();
    for (const target of targets) {
      next.set(targetKey(target), target);
    }
    setSelectedMap(next);
  }, []);

  const clear = useCallback(() => {
    setSelectedMap(new Map());
    lastClickedKeyRef.current = null;
    setReviewOpen(false);
  }, []);

  const openReview = useCallback(() => setReviewOpen(true), []);
  const closeReview = useCallback(() => setReviewOpen(false), []);

  const items = useMemo(() => Array.from(selectedMap.values()), [selectedMap]);

  const breakdown = useMemo<SelectionBreakdown>(() => {
    let movies = 0;
    let shows = 0;
    let episodes = 0;
    let files = 0;
    let totalBytes = 0;

    for (const t of items) {
      totalBytes += t.size || 0;
      if (t.kind === 'media') {
        files += 1;
      } else if (t.mediaType === 'movie') {
        movies += 1;
      } else if (t.mediaType === 'show') {
        shows += 1;
      } else {
        episodes += 1;
      }
    }

    return { movies, shows, episodes, files, totalBytes };
  }, [items]);

  const value = useMemo<SelectionContextValue>(
    () => ({
      items,
      selectedMap,
      count: items.length,
      breakdown,
      isSelected,
      toggle,
      toggleWithRange,
      selectMany,
      deselectMany,
      replaceAll,
      clear,
      reviewOpen,
      openReview,
      closeReview,
    }),
    [
      items,
      selectedMap,
      breakdown,
      isSelected,
      toggle,
      toggleWithRange,
      selectMany,
      deselectMany,
      replaceAll,
      clear,
      reviewOpen,
      openReview,
      closeReview,
    ]
  );

  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useSelection(): SelectionContextValue {
  const ctx = useContext(SelectionContext);
  if (!ctx) throw new Error('useSelection must be used within SelectionProvider');
  return ctx;
}
