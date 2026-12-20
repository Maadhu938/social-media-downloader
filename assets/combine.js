// Remux the two user-selected tracks locally. No upload or transcoding.
import { Input, ALL_FORMATS, BlobSource, Output, Mp4OutputFormat, AppendOnlyStreamTarget,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } from './mediabunny-1.66.8.js';

export async function combine(files, progress = () => {}, audioOnly = false) {
  const inputs = files.map(blob => new Input({source:new BlobSource(blob), formats:ALL_FORMATS}));
  try {
    const video = !audioOnly && (await Promise.all(inputs.map(input => input.getPrimaryVideoTrack()))).find(Boolean);
    const audio = (await Promise.all(inputs.map(input => input.getPrimaryAudioTrack()))).find(Boolean);
    if (!audio) throw Error('This file has no audio track.');
    if (!audioOnly && !video) throw Error('Choose one video and one audio file.');
    const parts = [];
    const target = new AppendOnlyStreamTarget(new WritableStream({
      write(bytes) { parts.push(new Blob([bytes])); }
    }));
    const output = new Output({target, format:new Mp4OutputFormat({fastStart:'fragmented'})});
    const picture = video && new EncodedVideoPacketSource(await video.getCodec());
    const sound = new EncodedAudioPacketSource(await audio.getCodec());
    if (picture) output.addVideoTrack(picture);
    output.addAudioTrack(sound);
    await output.start();
    let bytes = 0;
    const size = files.reduce((sum,file) => sum + file.size, 0);
    async function copy(track, destination) {
      let meta = {decoderConfig:await track.getDecoderConfig()};
      let count = 0;
      for await (const packet of new EncodedPacketSink(track).packets()) {
        await destination.add(packet, meta);
        meta = undefined;
        bytes += packet.data.byteLength;
        if (++count % 500 === 0) progress(Math.floor(100 * bytes / size));
      }
      destination.close();
      if (!count) throw Error('Empty track');
    }
    await Promise.all([picture && copy(video, picture), copy(audio, sound)]);
    await output.finalize();
    return new Blob(parts, {type:audioOnly ? 'audio/mp4' : 'video/mp4'});
  } finally {
    for (const input of inputs) input.dispose();
  }
}
