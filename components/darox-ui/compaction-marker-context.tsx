"use client";

import { createContext, useContext } from "react";
import type { CompactionMarkerItem } from "@/components/darox-ui/inline-timeline-parts";

export type { CompactionMarkerItem };

export const CompactionMarkersContext = createContext<CompactionMarkerItem[]>(
  [],
);

export function useCompactionMarkers(): CompactionMarkerItem[] {
  return useContext(CompactionMarkersContext);
}
