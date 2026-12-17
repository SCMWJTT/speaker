class SpeakerCaptureProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.maximum = Math.round(processorOptions.seconds * sampleRate);
    this.frames = 0;
    this.used = 0;
    this.blockSize = 4096;
    this.finished = false;
    this.channels = null;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.finish();
    };
  }

  flush() {
    if (!this.used) return;
    const samples = this.channels.map(channel => channel.slice(0, this.used));
    this.port.postMessage({ type: 'samples', samples }, samples.map(channel => channel.buffer));
    this.used = 0;
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    this.flush();
    this.port.postMessage({ type: 'end', frames: this.frames });
  }

  process([input]) {
    if (this.finished) return false;
    if (!input?.length) return true;
    if (!this.channels) {
      this.channels = Array.from({ length: Math.min(input.length, 2) }, () => new Float32Array(this.blockSize));
      this.port.postMessage({ type: 'start' });
    }
    let read = 0;
    const available = Math.min(input[0].length, this.maximum - this.frames);
    while (read < available) {
      const count = Math.min(this.blockSize - this.used, available - read);
      for (const [index, target] of this.channels.entries()) {
        const source = input[index] || input[0];
        target.set(source.subarray(read, read + count), this.used);
      }
      read += count;
      this.used += count;
      this.frames += count;
      if (this.used === this.blockSize) this.flush();
    }
    if (this.frames === this.maximum) this.finish();
    return !this.finished;
  }
}

registerProcessor('speaker-pcm-capture', SpeakerCaptureProcessor);
