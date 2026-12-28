import { useParams } from "react-router";
import { VulnerabilityListView } from "../components/VulnerabilityListView";

export function Vulnerabilities() {
  const { id } = useParams();
  return <VulnerabilityListView initialId={id} />;
}
