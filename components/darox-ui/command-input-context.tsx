"use client";

import { createContext, useContext } from "react";
import type { CommandInputItem } from "@/components/darox-ui/inline-timeline-parts";

export type { CommandInputItem };

export const CommandInputsContext = createContext<CommandInputItem[]>([]);

export function useCommandInputs(): CommandInputItem[] {
  return useContext(CommandInputsContext);
}
