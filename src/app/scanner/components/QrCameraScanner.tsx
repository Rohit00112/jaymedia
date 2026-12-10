'use client';

import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, CameraOff, Loader2, ShieldAlert } from 'lucide-react';

interface QrCameraScannerProps {
  active: boolean;
  paused: boolean;
  onScan: (rawText: string) => void;
  onStatusChange?: (status: 'inactive' | 'starting' | 'streaming' | 'error') => void;
}

export default function QrCameraScanner({
  active,
  paused,
  onScan,
  onStatusChange,
}: QrCameraScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanRef = useRef<{ value: string; time: number; locked: boolean }>({
    value: '',
    time: 0,
    locked: false,
  });
  const emptyFramesRef = useRef(0);
  const pausedRef = useRef(paused);
  const onScanRef = useRef(onScan);
  const onStatusChangeRef = useRef(onStatusChange);

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'ready' | 'error'>('idle');
  const [cameraError, setCameraError] = useState<string>('');

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    if (!active) {
      onStatusChangeRef.current?.('inactive');
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let animationFrameId = 0;

    const startCamera = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) {
          setCameraState('error');
          setCameraError(
            'Camera access requires HTTPS or localhost in a supported mobile/desktop browser. Use Manual Token Entry below.'
          );
          onStatusChangeRef.current?.('error');
        }
        return;
      }

      try {
        onStatusChangeRef.current?.('starting');

        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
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
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        if (!cancelled) {
          setCameraState('ready');
          onStatusChangeRef.current?.('streaming');
        }

        const scanFrame = () => {
          if (cancelled) return;

          const currentVideo = videoRef.current;
          const canvas = canvasRef.current;

          if (
            currentVideo &&
            canvas &&
            !pausedRef.current &&
            currentVideo.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
            currentVideo.videoWidth > 0 &&
            currentVideo.videoHeight > 0
          ) {
            // Strictly crop centered square matching the visible viewfinder box
            // so adjacent QRs on a 3x4 print sheet are never accidentally scanned.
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
              const imageData = ctx.getImageData(0, 0, targetSize, targetSize);
              const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'attemptBoth',
              });

              if (decoded?.data) {
                emptyFramesRef.current = 0;
                const now = Date.now();
                const isSameLocked =
                  lastScanRef.current.locked &&
                  decoded.data === lastScanRef.current.value &&
                  now - lastScanRef.current.time < 12000;

                if (!isSameLocked) {
                  lastScanRef.current = {
                    value: decoded.data,
                    time: now,
                    locked: true,
                  };
                  onScanRef.current(decoded.data);
                } else {
                  // Refresh timestamp while still staring at the same QR so holding
                  // the camera over a just-scanned pass never triggers false ALREADY_USED
                  lastScanRef.current.time = now;
                }
              } else {
                emptyFramesRef.current += 1;
                if (
                  lastScanRef.current.locked &&
                  emptyFramesRef.current >= 15 &&
                  Date.now() - lastScanRef.current.time > 1200
                ) {
                  lastScanRef.current.locked = false;
                }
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
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
    };
  }, [active]);

  if (!active) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper-deep px-6 py-10 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-line bg-white text-muted shadow-xs">
          <CameraOff className="h-5 w-5" />
        </div>
        <p className="text-center text-sm font-semibold text-ink">Camera Scanner Paused</p>
        <p className="mt-1 max-w-xs text-center text-xs leading-relaxed text-muted">
          Tap &ldquo;Start Camera&rdquo; above or use manual QR token verification below.
        </p>
      </div>
    );
  }

  if (cameraState === 'error') {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-amber-300 bg-amber-50 px-5 py-8 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-amber-200 bg-white text-amber-700">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <p className="text-center text-sm font-semibold text-amber-900">Camera Unavailable</p>
        <p className="mt-1.5 max-w-sm text-center text-xs leading-relaxed text-amber-800">
          {cameraError}
        </p>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-line-strong bg-ink shadow-sm">
      <video
        ref={videoRef}
        playsInline
        muted
        className="aspect-[4/3] w-full object-cover sm:aspect-video"
      />
      <canvas ref={canvasRef} className="hidden" />

      {/* Viewfinder overlay */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <div className="relative h-52 w-52 rounded-2xl border border-white/40 shadow-[0_0_0_9999px_rgba(17,24,21,0.52)] sm:h-60 sm:w-60">
          <span className="absolute -left-0.5 -top-0.5 h-7 w-7 rounded-tl-xl border-l-4 border-t-4 border-gold" />
          <span className="absolute -right-0.5 -top-0.5 h-7 w-7 rounded-tr-xl border-r-4 border-t-4 border-gold" />
          <span className="absolute -bottom-0.5 -left-0.5 h-7 w-7 rounded-bl-xl border-b-4 border-l-4 border-gold" />
          <span className="absolute -bottom-0.5 -right-0.5 h-7 w-7 rounded-br-xl border-b-4 border-r-4 border-gold" />
        </div>
        <span className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-white/95 px-3.5 py-1.5 text-[11px] font-semibold text-ink shadow-sm backdrop-blur">
          {cameraState === 'starting' ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-forest" />
              Starting rear camera...
            </>
          ) : paused ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-gold-deep" />
              Verification active — camera paused
            </>
          ) : (
            <>
              <Camera className="h-3.5 w-3.5 text-forest" />
              Align guest QR code inside frame
            </>
          )}
        </span>
      </div>
    </div>
  );
}
