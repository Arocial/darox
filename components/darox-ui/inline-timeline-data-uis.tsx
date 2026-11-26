"use client";

import { makeAssistantDataUI } from "@assistant-ui/react";
import { CommandInputCard } from "@/components/darox-ui/command-input-list";
import { CompactionMarker } from "@/components/darox-ui/compaction-marker-list";
import type {
  InlineCommandData,
  InlineCompactionData,
} from "@/components/darox-ui/inline-timeline-parts";

const InlineCommandDataUI = makeAssistantDataUI<InlineCommandData>({
  name: "command",
  render: ({ data }) => <CommandInputCard item={data} className="my-3" />,
});

const InlineCompactionDataUI = makeAssistantDataUI<InlineCompactionData>({
  name: "compaction",
  render: ({ data }) => <CompactionMarker marker={data} className="my-3" />,
});

export function InlineTimelineDataUIs() {
  return (
    <>
      <InlineCommandDataUI />
      <InlineCompactionDataUI />
    </>
  );
}
