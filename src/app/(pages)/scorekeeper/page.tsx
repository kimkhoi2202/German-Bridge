"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { AuthGate } from "@/components/AuthGate";
import { useGameViewportLock } from "../../useGameViewportLock";
import { ScorekeeperScreen, type ScorekeeperPayload } from "./ScorekeeperScreen";

export default function ScorekeeperPage() {
  return (
    <AuthGate>
      <ScorekeeperContent />
    </AuthGate>
  );
}

function ScorekeeperContent() {
  const active = useQuery(api.physicalScores.getActive) as ScorekeeperPayload | null | undefined;
  const createSheet = useMutation(api.physicalScores.createSheet);
  const recordHand = useMutation(api.physicalScores.recordHand);
  const undoLastHand = useMutation(api.physicalScores.undoLastHand);
  const updateDisplayOrder = useMutation(api.physicalScores.updateDisplayOrder);
  const finishSheet = useMutation(api.physicalScores.finishSheet);
  useGameViewportLock();

  return (
    <ScorekeeperScreen
      active={active}
      onCreateSheet={createSheet}
      onRecordHand={recordHand}
      onUndoLastHand={(sheetId) => undoLastHand({ sheetId })}
      onUpdateDisplayOrder={updateDisplayOrder}
      onFinishSheet={(sheetId) => finishSheet({ sheetId })}
    />
  );
}
