import { cameraFrameSrc } from "@/lib/cam-url";

interface Props {
  src: string;
  title: string;
  className: string;
  onLoad?: () => void;
  onError?: () => void;
}

// Keep camera scripts in a third-party frame. Media players need their own
// origin for streaming requests. They cannot open windows, submit forms,
// download files or navigate PeakCam. YouTube needs an origin for playback.
export function CameraFrame({ src, title, className, onLoad, onError }: Props) {
  const url = cameraFrameSrc(src);
  if (!url) return null;
  const youtube = new URL(url).hostname === "www.youtube.com";
  return <iframe
    src={url}
    title={title}
    className={className}
    sandbox="allow-scripts allow-same-origin"
    allow={youtube ? "autoplay; encrypted-media; fullscreen; picture-in-picture" : "autoplay; fullscreen"}
    referrerPolicy={youtube ? "strict-origin" : "no-referrer"}
    onLoad={onLoad}
    onError={onError}
  />;
}
