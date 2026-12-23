interface PlaceholderPageProps {
  title: string;
  description: string;
  points: string[];
}

export default function PlaceholderPage({ title, description, points }: PlaceholderPageProps) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <div className="card placeholder">
        <span className="pill pill-amber">Coming soon</span>
        <p>{description}</p>
        <ul className="checklist">
          {points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
