import { useEffect, useRef } from 'react';
import {
  registerSelectionMapper,
  type SelectionMapper,
} from '../utils/highlighting/SelectionMapping';

/**
 * Registers a surface's selection mapper while the component is mounted. The mapper need not be
 * stable: the latest one is read at key-press time.
 */
export function useSelectionMapper(mapper: SelectionMapper): void {
  const mapperRef = useRef(mapper);
  mapperRef.current = mapper;
  useEffect(() => registerSelectionMapper((range) => mapperRef.current(range)), []);
}
