// A picture out of a phone comes with the name the camera gave it. Nobody knows «IMG_0596.JPG»; everybody knows a picture and when.
const CAMERA = /^(?:IMG|DSC|DSCN|DSCF|PXL|MVIMG|Screenshot|Image|Photo|FullSizeRender|스크린샷|화면 캡처|[0-9A-F]{8}-[0-9A-F-]{27})[\w\s.,()오전후-]*\.(?:jpe?g|png|heic|heif|webp|gif)$/i;
export const cameraName = (title: string): boolean => CAMERA.test(title.trim().normalize('NFC'));
