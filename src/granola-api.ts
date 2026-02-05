import * as fs from "fs";
import * as path from "path";
import * as os from "os";

interface WorkOSTokens {
  access_token: string;
}

interface GranolaConfig {
  workos_tokens: string;
}

interface CalendarAttendee {
  email: string;
  responseStatus?: string;
  displayName?: string;
  self?: boolean;
}

interface GoogleCalendarEvent {
  id?: string;
  summary?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  attendees?: CalendarAttendee[];
}

interface PersonDetails {
  name?: string;
  email?: string;
  details?: {
    person?: {
      name?: { fullName?: string };
      employment?: { name?: string; title?: string };
      linkedin?: { handle?: string };
    };
  };
}

interface PeopleData {
  title?: string;
  creator?: PersonDetails;
  participants?: PersonDetails[];
}

export interface GranolaDocument {
  id: string;
  title: string;
  created_at: string;
  updated_at?: string;
  last_viewed_panel?: {
    content?: ProseMirrorNode;
  };
  notes_markdown?: string;
  notes_plain?: string;
  content?: string;
  raw_transcript?: string;
  google_calendar_event?: GoogleCalendarEvent;
  people?: PeopleData;
  summary?: string;
  overview?: string;
  chapters?: unknown;
  valid_meeting?: boolean;
  status?: string;
}

interface ProseMirrorNode {
  type: string;
  content?: ProseMirrorNode[];
  text?: string;
  marks?: { type: string }[];
  attrs?: Record<string, unknown>;
}

interface TranscriptSegment {
  source: string;
  text: string;
}

interface GetDocumentsResponse {
  docs: GranolaDocument[];
}

export class GranolaAPI {
  private accessToken: string | null = null;

  private loadCredentials(): string {
    const configPath = path.join(
      os.homedir(),
      "Library/Application Support/Granola/supabase.json"
    );

    if (!fs.existsSync(configPath)) {
      throw new Error(
        `Granola config file not found at ${configPath}. Make sure Granola is installed and you're logged in.`
      );
    }

    const configData = fs.readFileSync(configPath, "utf-8");
    const config: GranolaConfig = JSON.parse(configData);

    if (!config.workos_tokens) {
      throw new Error("No workos_tokens found in Granola config");
    }

    const workosTokens: WorkOSTokens = JSON.parse(config.workos_tokens);

    if (!workosTokens.access_token) {
      throw new Error("No access_token found in workos_tokens");
    }

    return workosTokens.access_token;
  }

  private getAccessToken(): string {
    if (!this.accessToken) {
      this.accessToken = this.loadCredentials();
    }
    return this.accessToken;
  }

  private async makeRequest<T>(
    url: string,
    body: Record<string, unknown>
  ): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.getAccessToken()}`,
        "Content-Type": "application/json",
        "User-Agent": "Granola/5.354.0",
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API error ${response.status}: ${errorText}`);
    }

    const data = await response.text();
    return JSON.parse(data) as T;
  }

  async getRecentDocuments(
    limit: number = 50,
    offset: number = 0
  ): Promise<GranolaDocument[]> {
    const response = await this.makeRequest<GetDocumentsResponse>(
      "https://api.granola.ai/v2/get-documents",
      {
        limit,
        offset,
        include_last_viewed_panel: true,
      }
    );

    return response.docs || [];
  }

  async getDocument(documentId: string): Promise<GranolaDocument | null> {
    const documents = await this.getRecentDocuments(100);
    return documents.find((d) => d.id === documentId) || null;
  }

  async getDocumentTranscript(documentId: string): Promise<string | null> {
    const segments = await this.makeRequest<TranscriptSegment[]>(
      "https://api.granola.ai/v1/get-document-transcript",
      {
        document_id: documentId,
      }
    );

    if (!segments || !Array.isArray(segments) || segments.length === 0) {
      return null;
    }

    const formattedTranscript = segments.map((segment) => {
      if (segment.source === "microphone") {
        return `**Me:** ${segment.text}`;
      } else if (segment.source === "system") {
        return `**System:** ${segment.text}`;
      }
      return segment.text;
    });

    return formattedTranscript.join("\n\n");
  }

  async getDocumentNotes(documentId: string): Promise<string | null> {
    const doc = await this.getDocument(documentId);

    if (!doc) {
      return null;
    }

    if (doc.notes_markdown) {
      return doc.notes_markdown;
    }

    if (doc.last_viewed_panel?.content) {
      return this.convertProseMirrorToMarkdown(doc.last_viewed_panel.content);
    }

    return null;
  }

  async searchDocuments(
    titlePattern: string,
    limit: number = 20
  ): Promise<GranolaDocument[]> {
    // Fetch a large batch to search through, then limit results
    const documents = await this.getRecentDocuments(100);
    const pattern = titlePattern.toLowerCase();

    return documents
      .filter((doc) => doc.title.toLowerCase().includes(pattern))
      .slice(0, limit);
  }

  convertProseMirrorToMarkdown(pmContent: ProseMirrorNode | null): string {
    if (!pmContent) {
      return "";
    }

    const processNode = (node: ProseMirrorNode): string => {
      const nodeType = node.type || "";
      const content = node.content || [];
      const text = node.text || "";

      if (nodeType === "text") {
        let result = text;
        const marks = node.marks || [];
        for (const mark of marks) {
          if (mark.type === "bold") {
            result = `**${result}**`;
          } else if (mark.type === "italic") {
            result = `*${result}*`;
          } else if (mark.type === "code") {
            result = `\`${result}\``;
          }
        }
        return result;
      }

      if (nodeType === "paragraph") {
        const paraText = content.map(processNode).join("");
        return paraText.trim() ? `${paraText}\n\n` : "";
      }

      if (nodeType === "heading") {
        const level = (node.attrs?.level as number) || 1;
        const headingText = content.map(processNode).join("");
        return `${"#".repeat(level)} ${headingText}\n\n`;
      }

      if (nodeType === "bulletList") {
        return content.map(processNode).join("");
      }

      if (nodeType === "listItem") {
        const itemText = content.map(processNode).join("");
        return `- ${itemText}`;
      }

      if (nodeType === "orderedList") {
        return content
          .map((child, i) => {
            const childText = processNode(child);
            return childText ? `${i + 1}. ${childText}` : "";
          })
          .join("");
      }

      if (nodeType === "codeBlock") {
        const codeText = content.map(processNode).join("");
        return `\`\`\`\n${codeText}\n\`\`\`\n\n`;
      }

      if (nodeType === "hardBreak") {
        return "\n";
      }

      if (content.length > 0) {
        return content.map(processNode).join("");
      }

      return "";
    };

    return processNode(pmContent);
  }
}
