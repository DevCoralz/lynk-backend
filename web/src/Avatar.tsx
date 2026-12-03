import { avatarColor, initials } from './utils';

type Props = {
  name: string;
  size?: number;
  pic?: string | null;
  online?: boolean;
};

export function Avatar({ name, size = 54, pic, online = false }: Props) {
  return (
    <span className="avatar-wrap" style={{ width: size, height: size }}>
      {pic ? (
        <img className="avatar-img" src={pic} alt="" width={size} height={size} />
      ) : (
        <span
          className="avatar"
          style={{
            width: size,
            height: size,
            background: avatarColor(name),
            fontSize: Math.round(size * 0.36),
          }}
        >
          {initials(name)}
        </span>
      )}
      {online ? <span className="online-dot" /> : null}
    </span>
  );
}
