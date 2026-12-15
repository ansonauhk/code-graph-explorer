import com.sourcegraph.Scip;
import java.nio.file.*;
public class Dump {
  public static void main(String[] a) throws Exception {
    Scip.Index idx = Scip.Index.parseFrom(Files.readAllBytes(Path.of(a[0])));
    System.out.println("metadata: " + idx.getMetadata().toString().replace("\n"," | "));
    System.out.println("external_symbols: " + idx.getExternalSymbolsCount());
    for (Scip.Document d : idx.getDocumentsList()) {
      if (a.length > 1 && !d.getRelativePath().contains(a[1])) continue;
      System.out.println("=== " + d.getRelativePath() + " lang=" + d.getLanguage() + " enc=" + d.getPositionEncoding());
      for (Scip.Occurrence o : d.getOccurrencesList())
        System.out.println("OCC " + o.getRangeList() + " roles=" + o.getSymbolRoles() + " enc=" + o.getEnclosingRangeList() + " " + o.getSymbol());
      for (Scip.SymbolInformation s : d.getSymbolsList()) {
        StringBuilder r = new StringBuilder();
        for (Scip.Relationship rel : s.getRelationshipsList()) r.append(" REL[").append(rel.getSymbol()).append(" ref=").append(rel.getIsReference()).append(" impl=").append(rel.getIsImplementation()).append(" typedef=").append(rel.getIsTypeDefinition()).append(" def=").append(rel.getIsDefinition()).append("]");
        System.out.println("SYM " + s.getSymbol() + " kind=" + s.getKind() + " encl=" + s.getEnclosingSymbol() + " disp=" + s.getDisplayName() + r);
      }
    }
  }
}
