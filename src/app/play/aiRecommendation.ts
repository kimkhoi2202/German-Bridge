export type AiRecommendationPhase = "bidding" | "playing";

export type AiDebugRecommendation =
  | {
      status: "thinking";
      phase: AiRecommendationPhase;
    }
  | {
      status: "error";
      phase?: AiRecommendationPhase;
      message: string;
    }
  | {
      status: "ready";
      phase: "bidding";
      bid: number;
      title: string;
      summary: string;
      confidence: string;
      topActions: string[];
    }
  | {
      status: "ready";
      phase: "playing";
      cardKeys: string[];
      title: string;
      summary: string;
      confidence: string;
      topActions: string[];
    };
