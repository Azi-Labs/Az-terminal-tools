import badge from "../assets/AZI-Badge.svg";

export function Logo({ size = 32 }: { size?: number }) {
  return <img className="logo-mark" src={badge} width={size} height={size} alt="" draggable={false} />;
}
