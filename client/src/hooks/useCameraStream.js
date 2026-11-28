import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shared webcam stream lifecycle hook.
 * Guarantees deterministic track teardown on disable, cancellation, or unmount
 * so switching between calibration modal and main viewport never leaks camera handles.
 */
export function useCameraStream({
  enabled,
  width = 640,
  height = 480,
  facingMode = "user",
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [stream, setStream] = useState(null);
  const [cameraError, setCameraError] = useState(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setStream(null);
    setCameraError(null);
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!enabled) {
      stopStream();
      return undefined;
    }

    setCameraError(null);

    if (!navigator?.mediaDevices?.getUserMedia) {
      setCameraError("Camera API unavailable in this browser context");
      return undefined;
    }

    navigator.mediaDevices
      .getUserMedia({
        video: {
          width: { ideal: width },
          height: { ideal: height },
          facingMode,
        },
        audio: false,
      })
      .then((mediaStream) => {
        if (cancelled) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = mediaStream;
        setStream(mediaStream);
        setCameraError(null);
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          videoRef.current.onloadedmetadata = () => {
            videoRef.current
              ?.play()
              .catch((e) => console.warn("Video play error:", e));
          };
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn("Webcam access error:", err?.message || err);
          setCameraError(err?.message || "Camera permission denied");
        }
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [enabled, width, height, facingMode, stopStream]);

  useEffect(() => {
    if (stream && videoRef.current && videoRef.current.srcObject !== stream) {
      videoRef.current.srcObject = stream;
      videoRef.current
        .play()
        .catch((e) => console.warn("Video play sync warning:", e));
    }
  }, [stream]);

  return { videoRef, stream, cameraError, stopStream };
}
