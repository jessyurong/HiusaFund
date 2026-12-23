export default function Spinner({ full = false, label = 'Loading' }: { full?: boolean; label?: string }) {
  if (full) {
    return (
      <div className="spinner-full" role="status" aria-label={label}>
        <span className="spinner" aria-hidden="true" />
      </div>
    );
  }
  return <span className="spinner" role="status" aria-label={label} />;
}
