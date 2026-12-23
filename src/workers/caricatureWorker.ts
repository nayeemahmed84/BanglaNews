import {
    applyCaricatureToImageData,
    type CaricatureOptions,
    type FaceRegion
} from '../utils/caricatureFilter';

export interface CaricatureWorkerRequest {
    id: number;
    buffer: ArrayBuffer;
    width: number;
    height: number;
    options: CaricatureOptions;
    preDetectedFace?: FaceRegion | null;
}

export interface CaricatureWorkerResponse {
    id: number;
    buffer: ArrayBuffer;
    width: number;
    height: number;
}

self.onmessage = (event: MessageEvent<CaricatureWorkerRequest>) => {
    const { id, buffer, width, height, options, preDetectedFace } = event.data;
    const pixels = new Uint8ClampedArray(buffer);
    const input: ImageData =
        typeof ImageData !== 'undefined'
            ? new ImageData(pixels, width, height)
            : ({ data: pixels, width, height, colorSpace: 'srgb' } as ImageData);

    const output = applyCaricatureToImageData(input, options, preDetectedFace);
    const outBuffer = output.data.buffer.slice(
        output.data.byteOffset,
        output.data.byteOffset + output.data.byteLength
    ) as ArrayBuffer;

    const response: CaricatureWorkerResponse = {
        id,
        buffer: outBuffer,
        width: output.width,
        height: output.height
    };
    (self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
        response,
        [outBuffer]
    );
};
