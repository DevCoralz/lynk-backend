export default function Logo() {
  return (
    <svg
      className="logo"
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="LynkChat logo"
    >
      {/* Speech bubble circle (measured: center 49.25,48.0 r=31.25 stroke=5.1) */}
      <circle
        cx="49.25"
        cy="48"
        r="31.25"
        fill="none"
        stroke="#0099FF"
        strokeWidth="5.1"
      />

      {/* Filled tail (traced from original) */}
      <path
        d="M 17.62 73.12 L 22.12 73.12 L 22.75 73.75 L 22.5 74.5 L 23.88 74.88 L 28.38 78.5 L 16.12 82.38 L 14.62 82.25 L 14.25 81.5 L 17.5 73.25 Z"
        fill="#0099FF"
      />

      {/* Telephone handset (traced from original) */}
      <path
        d="M 25.38 43.75 L 36.38 44.0 L 36.0 45.62 L 34.25 47.88 L 34.38 49.75 L 40.75 56.25 L 48.12 60.5 L 50.0 60.88 L 54.0 57.5 L 55.0 57.5 L 55.0 68.12 L 51.88 68.12 L 46.25 66.75 L 37.25 61.88 L 33.25 58.25 L 28.75 52.62 L 26.38 47.88 L 25.5 44.12 Z"
        fill="#0099FF"
      />

      {/* Paper plane (traced from original) */}
      <path
        d="M 67.5 30.12 L 70.62 33.88 L 68.0 45.88 L 51.75 46.25 L 64.5 35.38 L 63.75 35.12 L 50.0 42.12 L 50.0 36.12 L 67.0 30.25 Z"
        fill="#0099FF"
      />
    </svg>
  );
}
