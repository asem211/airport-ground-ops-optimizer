import { createRng } from './data';

export interface CongestionFeatures {
  activeTaxiCount: number;
  runwayQueueLen: number;
  heavyRatioAhead: number;
  unimpededTaxiSec: number;
  isSingleRunwayOps: boolean;
  bankWaveDensity: number; // 0..1
}

interface DecisionStump {
  featureIndex: number;
  threshold: number;
  leftVal: number;
  rightVal: number;
}

export interface TrainedCongestionModel {
  baseMean: number;
  stumps: DecisionStump[];
  learningRate: number;
  analyticMaeSec: number;
  mlMaeSec: number;
  trainingSamples: number;
}

function featurize(f: CongestionFeatures): number[] {
  return [
    f.activeTaxiCount,
    f.runwayQueueLen,
    f.heavyRatioAhead,
    f.unimpededTaxiSec,
    f.isSingleRunwayOps ? 1 : 0,
    f.bankWaveDensity,
  ];
}

export function analyticTaxiCongestionEstimate(f: CongestionFeatures): number {
  // Analytic proxy: unimpeded + queue wait (~85s per aircraft) + light linear taxi interaction
  return Math.round(f.unimpededTaxiSec + f.runwayQueueLen * 85 + f.activeTaxiCount * 8);
}

/**
 * Generates labeled congestion examples from simulation dynamics (nonlinear queueing,
 * heavy-wake blocking, single-runway bottlenecking, and bank-wave saturation)
 * and trains a deterministic Gradient Boosted Stump ensemble.
 */
export function trainMlCongestionModel(seed = 777): TrainedCongestionModel {
  const rng = createRng(seed);
  const sampleCount = 600;
  const X: number[][] = [];
  const y: number[] = [];
  const analyticPreds: number[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const activeTaxiCount = Math.floor(rng() * 14);
    const runwayQueueLen = Math.floor(rng() * 10);
    const heavyRatioAhead = Number((rng() * 0.75).toFixed(2));
    const unimpededTaxiSec = 95 + Math.floor(rng() * 130);
    const isSingleRunwayOps = rng() < 0.25;
    const bankWaveDensity = Number(rng().toFixed(2));

    const feat: CongestionFeatures = {
      activeTaxiCount,
      runwayQueueLen,
      heavyRatioAhead,
      unimpededTaxiSec,
      isSingleRunwayOps,
      bankWaveDensity,
    };

    // True simulated nonlinear taxi-out + queue delay ground truth
    const sepPerLead = 72 + heavyRatioAhead * 58;
    const queueDelay = runwayQueueLen * sepPerLead * (isSingleRunwayOps ? 1.38 : 1.0);
    const taxiConflictDelay =
      Math.pow(Math.max(0, activeTaxiCount - 3), 1.35) * (7.5 + bankWaveDensity * 6.5);
    const noise = (rng() - 0.5) * 18;
    const actualSec = Math.max(
      unimpededTaxiSec,
      Math.round(unimpededTaxiSec + queueDelay + taxiConflictDelay + noise),
    );

    X.push(featurize(feat));
    y.push(actualSec);
    analyticPreds.push(analyticTaxiCongestionEstimate(feat));
  }

  // Train/Val split (450 train, 150 validation)
  const trainN = 450;
  const baseMean = y.slice(0, trainN).reduce((a, b) => a + b, 0) / trainN;
  const preds = new Array<number>(trainN).fill(baseMean);
  const learningRate = 0.16;
  const numStumps = 28;
  const stumps: DecisionStump[] = [];

  for (let m = 0; m < numStumps; m++) {
    const residuals = y.slice(0, trainN).map((target, idx) => target - preds[idx]);
    let bestLoss = Infinity;
    let bestStump: DecisionStump = { featureIndex: 0, threshold: 0, leftVal: 0, rightVal: 0 };

    for (let fIdx = 0; fIdx < 6; fIdx++) {
      const vals = Array.from(new Set(X.slice(0, trainN).map((row) => row[fIdx]))).sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(vals.length / 10));
      for (let vi = 0; vi < vals.length; vi += step) {
        const thr = vals[vi];
        let lSum = 0;
        let lCnt = 0;
        let rSum = 0;
        let rCnt = 0;
        for (let i = 0; i < trainN; i++) {
          if (X[i][fIdx] <= thr) {
            lSum += residuals[i];
            lCnt++;
          } else {
            rSum += residuals[i];
            rCnt++;
          }
        }
        if (lCnt === 0 || rCnt === 0) continue;
        const lMean = lSum / lCnt;
        const rMean = rSum / rCnt;
        let sse = 0;
        for (let i = 0; i < trainN; i++) {
          const pred = X[i][fIdx] <= thr ? lMean : rMean;
          const diff = residuals[i] - pred;
          sse += diff * diff;
        }
        if (sse < bestLoss) {
          bestLoss = sse;
          bestStump = { featureIndex: fIdx, threshold: thr, leftVal: lMean, rightVal: rMean };
        }
      }
    }

    stumps.push(bestStump);
    for (let i = 0; i < trainN; i++) {
      const delta =
        X[i][bestStump.featureIndex] <= bestStump.threshold ? bestStump.leftVal : bestStump.rightVal;
      preds[i] += learningRate * delta;
    }
  }

  // Evaluate out-of-sample MAE on validation slice [450..600)
  let analyticErrSum = 0;
  let mlErrSum = 0;
  const valCount = sampleCount - trainN;
  for (let i = trainN; i < sampleCount; i++) {
    let mlPred = baseMean;
    for (const st of stumps) {
      mlPred += learningRate * (X[i][st.featureIndex] <= st.threshold ? st.leftVal : st.rightVal);
    }
    mlErrSum += Math.abs(y[i] - mlPred);
    analyticErrSum += Math.abs(y[i] - analyticPreds[i]);
  }

  return {
    baseMean,
    stumps,
    learningRate,
    analyticMaeSec: Number((analyticErrSum / valCount).toFixed(1)),
    mlMaeSec: Number((mlErrSum / valCount).toFixed(1)),
    trainingSamples: trainN,
  };
}

let cachedModel: TrainedCongestionModel | null = null;

export function getMlCongestionModel(): TrainedCongestionModel {
  if (!cachedModel) {
    cachedModel = trainMlCongestionModel(777);
  }
  return cachedModel;
}

export function predictTaxiOutWithMl(
  model: TrainedCongestionModel,
  features: CongestionFeatures,
): number {
  const vec = featurize(features);
  let pred = model.baseMean;
  for (const st of model.stumps) {
    pred += model.learningRate * (vec[st.featureIndex] <= st.threshold ? st.leftVal : st.rightVal);
  }
  return Math.max(features.unimpededTaxiSec, Math.round(pred));
}
