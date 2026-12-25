import { useLayoutEffect } from 'react';
import type { FormatCategory } from '../../shared/types';

/** Everything that can be acted on takes the colour of this family while the caller is shown. Otherwise it is the blue of the butterfly. */
export function useAccent(family: FormatCategory | null | undefined): void {
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    if (family) dataset.family = family;
    return () => {
      delete dataset.family;
    };
  }, [family]);
}
