// Streaming 8 kHz graph of Silero VAD 6.3. See LICENSE and README.md.
// All inference runs locally. Only immutable parameters are shared between calls.
import encoded from "./weights.json";
import { b64decode } from "../audio";

function loadWeights() {
  const params = new Map<string, Float32Array>();
  for (const [name, data] of Object.entries(encoded)) {
    params.set(name, new Float32Array(b64decode(data).buffer));
  }
  const get = (name: string) => params.get(name)!;
  return {
    basis: get("stft.forward_basis_buffer"),
    layers: [0,1,2,3].map(i => ({
      kernel: get(`encoder.${i}.reparam_conv.weight`),
      bias: get(`encoder.${i}.reparam_conv.bias`),
    })),
    wx: get("decoder.rnn.weight_ih"), bx: get("decoder.rnn.bias_ih"),
    wh: get("decoder.rnn.weight_hh"), bh: get("decoder.rnn.bias_hh"),
    out: get("decoder.decoder.2.weight"), bias: get("decoder.decoder.2.bias")[0],
  };
}
let shared: ReturnType<typeof loadWeights> | undefined;

function dot(a: Float32Array, x: number, b: Float32Array, y: number, len: number) {
  let sum = 0;
  for (let i=0; i<len; i++) sum += a[x+i]*b[y+i];
  return sum;
}

function convolve(layer: {kernel: Float32Array; bias: Float32Array},
  input: Float32Array, output: Float32Array, steps: number, stride: number) {
  const {kernel, bias} = layer;
  const width = kernel.length / (3*bias.length);
  for (let t=0; t<steps; t+=stride) {
    // Three taps, zero padding on both sides.
    const first = t === 0 ? 1 : 0;
    const last = t + 1 === steps ? 2 : 3;
    for (let j=0; j<bias.length; j++) {
      const sum = bias[j] + dot(kernel, (3*j+first)*width, input, (t-1+first)*width, (last-first)*width);
      output[t/stride*bias.length+j] = Math.max(0, sum);
    }
  }
}

const sigmoid = (x: number) => 1/(1+Math.exp(-x));

export class Silero8k {
  private readonly weights = shared ??= loadWeights();
  private readonly wave = new Float32Array(320);
  private readonly a = new Float32Array(4*65);
  private readonly b = new Float32Array(4*128);
  private readonly h = new Float32Array(128);
  private readonly cell = new Float32Array(128);

  /** One 32 ms block. The previous 4 ms and both recurrent states belong to this call. */
  score(frame: Int16Array) {
    if (frame.length !== 256) throw new RangeError("Silero requires 256 samples at 8 kHz");
    const {wave, a, b, h, cell, weights: w} = this;
    wave.copyWithin(0,256,288);
    for (let i=0; i<256; i++) wave[32+i] = frame[i]/32768;
    for (let i=0; i<32; i++) wave[288+i] = wave[286-i];
    for (let t=0; t<4; t++) {
      for (let k=0; k<65; k++) {
        const real = dot(w.basis,k*128,wave,t*64,128);
        const imag = dot(w.basis,(k+65)*128,wave,t*64,128);
        a[t*65+k] = Math.sqrt(real*real+imag*imag);
      }
    }
    convolve(w.layers[0],a,b,4,1);
    convolve(w.layers[1],b,a,4,2);
    convolve(w.layers[2],a,b,2,2);
    convolve(w.layers[3],b,a,1,1);
    // Reuse b for the four LSTM gates, in PyTorch input/forget/cell/output order.
    for (let i=0; i<512; i++) {
      b[i] = dot(w.wx,i*128,a,0,128)+w.bx[i]+dot(w.wh,i*128,h,0,128)+w.bh[i];
    }
    let result = w.bias;
    for (let j=0; j<128; j++) {
      cell[j] = sigmoid(b[j+128])*cell[j] + sigmoid(b[j])*Math.tanh(b[j+256]);
      h[j] = sigmoid(b[j+384])*Math.tanh(cell[j]);
      result += Math.max(0,h[j])*w.out[j];
    }
    return sigmoid(result);
  }
}
