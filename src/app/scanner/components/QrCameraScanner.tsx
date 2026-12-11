'use client';

import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CameraOff,
  Flashlight,
  FlashlightOff,
  Loader2,
  RefreshCw,
  ShieldAlert,
  SwitchCamera,
} from 'lucide-react';

interface QrCameraScannerProps {
  active: boolean;
  paused: boolean;
  onScan: (rawText: string) => void;
  onStatusChange?: (
    status: 'inactive' | 'starting' | 'streaming' | 'error'
  ) => void;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
}

const DECODE_INTERVAL_MS = 140; // ~7 FPS keeps gate phones cool while staying snappy

export default function QrCameraScanner({
  active,
  paused,
  onScan,
  onStatusChange,
}: QrCameraScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScanRef = useRef<{ value: string; time: number; locked: boolean }>({
    value: '',
    time: 0,
    locked: false,
  });
  const emptyFramesRef = useRef(0);
  const lastDecodeAtRef = useRef(0);
  const decodingRef = useRef(false);
  const pausedRef = useRef(paused);
  const onScanRef = useRef(onScan);
  const onStatusChangeRef = useRef(onStatusChange);

  const [cameraState, setCameraState] = useState<
    'idle' | 'starting' | 'ready' | 'error'
  >('idle');
  const [cameraError, setCameraError] = useState<string>('');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>(
    'environment'
  );
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const stopMediaTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!active) {
      stopMediaTracks();
      queueMicrotask(() => {
        setCameraState('idle');
        setCameraError('');
        setTorchSupported(false);
        setTorchOn(false);
      });
      onStatusChangeRef.current?.('inactive');
      return;
    }

    let cancelled = false;
    let animationFrameId = 0;

    onStatusChangeRef.current?.('starting');
    queueMicrotask(() => {
      if (cancelled) return;
      setCameraState('starting');
      setCameraError('');
      setTorchSupported(false);
      setTorchOn(false);
    });

    // Create native BarcodeDetector when available (faster and better in low light on Android Chrome)
    let nativeDetector: NativeBarcodeDetector | null = null;
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        const Ctor = (
          window as unknown as { BarcodeDetector: BarcodeDetectorCtor }
        ).BarcodeDetector;
        nativeDetector = new Ctor({ formats: ['qr_code'] });
      } catch {
        nativeDetector = null;
      }
    }

    const handleDecodedValue = (rawValue: string | null) => {
      if (rawValue) {
        emptyFramesRef.current = 0;
        const now = Date.now();
        const isSameLocked =
          lastScanRef.current.locked &&
          rawValue === lastScanRef.current.value &&
          now - lastScanRef.current.time < 12000;

        if (!isSameLocked) {
          lastScanRef.current = {
            value: rawValue,
            time: now,
            locked: true,
          };
          onScanRef.current(rawValue);
        } else {
          lastScanRef.current.time = now;
        }
      } else {
        emptyFramesRef.current += 1;
        if (
          lastScanRef.current.locked &&
          emptyFramesRef.current >= 8 &&
          Date.now() - lastScanRef.current.time > 1200
        ) {
          lastScanRef.current.locked = false;
        }
      }
    };

    const startCamera = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        if (!cancelled) {
          setCameraState('error');
          setCameraError(
            'Camera access requires HTTPS or localhost in a supported browser. Use Manual Token Entry below.'
          );
          onStatusChangeRef.current?.('error');
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;

        // Detect flashlight / torch capability on the video track
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          if (caps?.torch) {
            setTorchSupported(true);
          }
        }

        video.srcObject = stream;
        await video.play();

        if (!cancelled) {
          setCameraState('ready');
          onStatusChangeRef.current?.('streaming');
        }

        const scanFrame = () => {
          if (cancelled) return;

          const now = Date.now();
          const currentVideo = videoRef.current;
          const canvas = canvasRef.current;

          if (
            !decodingRef.current &&
            now - lastDecodeAtRef.current >= DECODE_INTERVAL_MS &&
            currentVideo &&
            canvas &&
            !pausedRef.current &&
            currentVideo.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
            currentVideo.videoWidth > 0 &&
            currentVideo.videoHeight > 0
          ) {
            lastDecodeAtRef.current = now;
            const vw = currentVideo.videoWidth;
            const vh = currentVideo.videoHeight;
            const cropSize = Math.round(Math.min(vw, vh) * 0.66);
            const sx = Math.max(0, Math.round((vw - cropSize) / 2));
            const sy = Math.max(0, Math.round((vh - cropSize) / 2));
            const targetSize = Math.min(480, cropSize);

            canvas.width = targetSize;
            canvas.height = targetSize;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(
                currentVideo,
                sx,
                sy,
                cropSize,
                cropSize,
                0,
                0,
                targetSize,
                targetSize
              );

              if (nativeDetector) {
                decodingRef.current = true;
                nativeDetector
                  .detect(canvas)
                  .then((barcodes) => {
                    if (cancelled || pausedRef.current) return;
                    const value = barcodes[0]?.rawValue?.trim() || null;
                    if (value) {
                      handleDecodedValue(value);
                      return;
                    }
                    // Fallback to jsQR on the same cropped frame if native found nothing
                    const imageData = ctx.getImageData(
                      0,
                      0,
                      targetSize,
                      targetSize
                    );
                    const decoded = jsQR(
                      imageData.data,
                      imageData.width,
                      imageData.height,
                      { inversionAttempts: 'attemptBoth' }
                    );
                    handleDecodedValue(decoded?.data || null);
                  })
                  .catch(() => {
                    nativeDetector = null;
                  })
                  .finally(() => {
                    decodingRef.current = false;
                  });
              } else {
                const imageData = ctx.getImageData(
                  0,
                  0,
                  targetSize,
                  targetSize
                );
                const decoded = jsQR(
                  imageData.data,
                  imageData.width,
                  imageData.height,
                  { inversionAttempts: 'attemptBoth' }
                );
                handleDecodedValue(decoded?.data || null);
              }
            }
          }

          animationFrameId = window.requestAnimationFrame(scanFrame);
        };

        animationFrameId = window.requestAnimationFrame(scanFrame);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to access device camera.';
        setCameraState('error');
        setCameraError(
          message.includes('Permission') || message.includes('NotAllowedError')
            ? 'Camera permission denied. Allow camera access in browser settings or use Manual Token Entry below.'
            : `${message} Use Manual Token Entry below if camera hardware is unavailable.`
        );
        onStatusChangeRef.current?.('error');
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      if (animationFrameId) {
        window.cancelAnimationFrame(animationFrameId);
      }
      stopMediaTracks();
    };
  }, [active, facingMode, retryTick]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const nextState = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextState } as MediaTrackConstraintSet],
      });
      setTorchOn(nextState);
    } catch {
      setTorchSupported(false);
    }
  };

  if (!active) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-paper-deep px-6 py-10 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-line bg-card text-muted">
          <CameraOff className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="text-center text-sm font-semibold text-ink">
          Camera Scanner Paused
        </p>
        <p className="mt-1 max-w-xs text-center text-xs leading-relaxed text-muted">
          Tap &ldquo;Start Camera&rdquo; above or use manual / handheld barcode
          verification below.
        </p>
      </div>
    );
  }

  if (cameraState === 'error') {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-amber-300 bg-amber-50 px-5 py-8 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-amber-200 bg-card text-amber-800">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="text-center text-sm font-semibold text-amber-950">
          Camera Unavailable
        </p>
        <p className="mt-1.5 max-w-sm text-center text-xs leading-relaxed text-amber-900">
          {cameraError}
        </p>
        <button
          type="button"
          onClick={() => {
            setCameraState('starting');
            setCameraError('');
            setRetryTick((n) => n + 1);
          }}
          className="mt-4 inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Retry Camera</span>
        </button>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-line-strong bg-ink shadow-xs">
      <video
        ref={videoRef}
        playsInline
        muted
        className="aspect-[4/3] w-full object-cover sm:aspect-video"
      />
      <canvas ref={canvasRef} className="hidden" />

      {/* Camera Hardware Controls (Torch + Camera Switch) */}
      {cameraState === 'ready' && (
        <div className="absolute right-3 top-3 z-10 flex items-center gap-2">
          {torchSupported && (
            <button
              type="button"
              onClick={() => void handleToggleTorch()}
              aria-label={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
              aria-pressed={torchOn}
              className={`inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center rounded-lg border px-2.5 text-xs font-semibold backdrop-blur transition ${
                torchOn
                  ? 'border-gold bg-gold text-ink'
                  : 'border-white/25 bg-ink/70 text-white hover:bg-ink/90'
              }`}
            >
              {torchOn ? (
                <FlashlightOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Flashlight className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setFacingMode((prev) =>
                prev === 'environment' ? 'user' : 'environment'
              )
            }
            aria-label="Switch front or rear camera"
            title="Switch Camera"
            className="inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-ink/70 px-2.5 text-white backdrop-blur transition hover:bg-ink/90"
          >
            <SwitchCamera className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Viewfinder overlay */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <div className="relative h-52 w-52 rounded-xl border border-white/40 shadow-[0_0_0_9999px_rgba(17,24,21,0.52)] sm:h-60 sm:w-60">
          <span className="absolute -left-0.5 -top-0.5 h-7 w-7 rounded-tl-lg border-l-4 border-t-4 border-gold" />
          <span className="absolute -right-0.5 -top-0.5 h-7 w-7 rounded-tr-lg border-r-4 border-t-4 border-gold" />
          <span className="absolute -bottom-0.5 -left-0.5 h-7 w-7 rounded-bl-lg border-b-4 border-l-4 border-gold" />
          <span className="absolute -bottom-0.5 -right-0.5 h-7 w-7 rounded-br-lg border-b-4 border-r-4 border-gold" />
        </div>
        <span className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-white/95 px-3.5 py-1.5 text-[11px] font-semibold text-ink shadow-sm">
          {cameraState === 'starting' ? (
            <>
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-forest"
                aria-hidden="true"
              />
              Starting {facingMode === 'environment' ? 'rear' : 'front'} camera...
            </>
          ) : paused ? (
            <>
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-accent"
                aria-hidden="true"
              />
              Verification active, camera paused
            </>
          ) : (
            <>
              <Camera className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
              Align guest QR code inside frame
            </>
          )}
        </span>
      </div>
    </div>
  );
}
