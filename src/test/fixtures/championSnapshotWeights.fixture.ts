const actionDim = 130;
const bidTrickDim = 26;
const hiddenDim = 1;

const hiddenRow = [0];
const actionRows = Array.from({ length: actionDim }, () => hiddenRow);
const bidTrickRows = Array.from({ length: bidTrickDim }, () => hiddenRow);

const model = {
  checkpointId: "test-champion-snapshot",
  inference: {
    policyLogitWeight: 0.3,
    bidScoring: "calibrated",
    bidAggression: -0.7,
  },
  architecture: {
    architectureVersion: 2,
    featureDim: 1,
    hiddenDim,
    actionDim,
    valueDim: 1,
    bidTrickDim,
    auxiliaryHeadsTrained: true,
  },
  layers: {
    encoder0Weight: [hiddenRow],
    encoder0Bias: [0],
    encoder2Weight: [hiddenRow],
    encoder2Bias: [0],
    policyWeight: actionRows,
    policyBias: Array.from({ length: actionDim }, () => 0),
    valueWeight: [hiddenRow],
    valueBias: [0],
    actionValueWeight: actionRows,
    actionValueBias: Array.from({ length: actionDim }, () => 0),
    bidTricksWeight: bidTrickRows,
    bidTricksBias: Array.from({ length: bidTrickDim }, () => 0),
  },
};

const championSnapshotWeightsFixture = {
  checkpointId: "test-champion-portfolio",
  portfolio: {
    selectorMetric: "test",
    baselineCheckpointId: model.checkpointId,
    selection: [
      { playerCount: 4, tricksPerHand: 1, checkpointId: model.checkpointId },
      { playerCount: 4, tricksPerHand: 4, checkpointId: model.checkpointId },
      { playerCount: 4, tricksPerHand: 5, checkpointId: model.checkpointId },
      { playerCount: 6, tricksPerHand: 10, checkpointId: model.checkpointId },
    ],
    models: {
      [model.checkpointId]: model,
    },
  },
};

export default championSnapshotWeightsFixture;
