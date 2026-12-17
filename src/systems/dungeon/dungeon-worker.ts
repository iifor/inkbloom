import { generateGarden } from './generate';

self.onmessage = ({ data }: MessageEvent<{ variant: number; seed: number }>) => {
  const packet = generateGarden(data.variant, data.seed);
  self.postMessage(packet.data, { transfer: packet.transfer });
};
