export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          monthly_savings_contribution: number;
          net_worth_goal: number;
          monthly_cashflow_goal: number;
          external_net_worth: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          monthly_savings_contribution?: number;
          net_worth_goal?: number;
          monthly_cashflow_goal?: number;
          external_net_worth?: number;
        };
        Update: {
          monthly_savings_contribution?: number;
          net_worth_goal?: number;
          monthly_cashflow_goal?: number;
          external_net_worth?: number;
        };
        Relationships: [];
      };
      amplicons: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          ai_type: string;
          face_value: number;
          term_months: number;
          interest_pct: number;
          start_date: string;
          income_type: "STI" | "LTI";
          is_bonus: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          name: string;
          ai_type?: string;
          face_value: number;
          term_months: number;
          interest_pct: number;
          start_date: string;
          income_type?: "STI" | "LTI";
          is_bonus?: boolean;
        };
        Update: {
          name?: string;
          ai_type?: string;
          face_value?: number;
          term_months?: number;
          interest_pct?: number;
          start_date?: string;
          income_type?: "STI" | "LTI";
          is_bonus?: boolean;
        };
        Relationships: [];
      };
      locs: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          loc_type: "HELOC" | "PLOC";
          size: number;
          utilization: number;
          interest_pct: number;
          utilization_updated_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          name: string;
          loc_type: "HELOC" | "PLOC";
          size: number;
          utilization?: number;
          interest_pct?: number;
        };
        Update: {
          name?: string;
          loc_type?: "HELOC" | "PLOC";
          size?: number;
          utilization?: number;
          interest_pct?: number;
          utilization_updated_at?: string;
        };
        Relationships: [];
      };
      projections: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          msc: number;
          investment_size_factor: number;
          term_months: number;
          investment_interest_pct: number;
          loc_increase: number;
          loc_interest_pct: number;
          market_return_pct: number;
          payoff_upgrade_months: number;
          continuous_growth: boolean;
          perpetual_mix: number;
          perpetual_yield_pct: number;
          perpetual_trigger_size: number;
          msc_end_month: number | null;
          withdrawal_amount: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          name?: string;
          msc?: number;
          investment_size_factor?: number;
          term_months?: number;
          investment_interest_pct?: number;
          loc_increase?: number;
          loc_interest_pct?: number;
          market_return_pct?: number;
          payoff_upgrade_months?: number;
          continuous_growth?: boolean;
          perpetual_mix?: number;
          perpetual_yield_pct?: number;
          perpetual_trigger_size?: number;
          msc_end_month?: number | null;
          withdrawal_amount?: number;
        };
        Update: {
          name?: string;
          msc?: number;
          investment_size_factor?: number;
          term_months?: number;
          investment_interest_pct?: number;
          loc_increase?: number;
          loc_interest_pct?: number;
          market_return_pct?: number;
          payoff_upgrade_months?: number;
          continuous_growth?: boolean;
          perpetual_mix?: number;
          perpetual_yield_pct?: number;
          perpetual_trigger_size?: number;
          msc_end_month?: number | null;
          withdrawal_amount?: number;
        };
        Relationships: [];
      };
      dashboard_projection_settings: {
        Row: {
          user_id: string;
          next_draw_size: number | null;
          investment_interest_pct: number;
          term_months: number;
          loc_interest_pct: number;
          loc_increase: number;
          horizon_months: number;
          start_delay_months: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          next_draw_size?: number | null;
          investment_interest_pct?: number;
          term_months?: number;
          loc_interest_pct?: number;
          loc_increase?: number;
          horizon_months?: number;
          start_delay_months?: number;
        };
        Update: {
          next_draw_size?: number | null;
          investment_interest_pct?: number;
          term_months?: number;
          loc_interest_pct?: number;
          loc_increase?: number;
          horizon_months?: number;
          start_delay_months?: number;
        };
        Relationships: [];
      };
      investment_options: {
        Row: { id: string; user_id: string; name: string; created_at: string; updated_at: string };
        Insert: { user_id: string; name: string };
        Update: { name?: string };
        Relationships: [];
      };
      investment_option_versions: {
        Row: {
          id: string;
          user_id: string;
          option_id: string;
          effective_month: string;
          option_type: "amortized" | "interest_only" | "appreciation";
          rate_pct: number;
          term_months: number | null;
          liquid: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          option_id: string;
          effective_month: string;
          option_type: "amortized" | "interest_only" | "appreciation";
          rate_pct: number;
          term_months?: number | null;
          liquid: boolean;
        };
        Update: {
          effective_month?: string;
          option_type?: "amortized" | "interest_only" | "appreciation";
          rate_pct?: number;
          term_months?: number | null;
          liquid?: boolean;
        };
        Relationships: [];
      };
      amplicon_splits: {
        Row: { id: string; seq: number; user_id: string; amplicon_id: string; created_at: string };
        Insert: { user_id: string; amplicon_id: string };
        Update: Record<string, never>;
        Relationships: [];
      };
      amplicon_allocations: {
        Row: {
          id: string;
          user_id: string;
          split_id: string;
          investment_option_id: string;
          pct: number;
          created_at: string;
        };
        Insert: { user_id: string; split_id: string; investment_option_id: string; pct: number };
        Update: Record<string, never>;
        Relationships: [];
      };
      fund_moves: {
        Row: {
          id: string;
          user_id: string;
          from_option_id: string | null;
          to_option_id: string | null;
          amount: number;
          move_month: string;
          stranded_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          from_option_id?: string | null;
          to_option_id?: string | null;
          amount: number;
          move_month: string;
        };
        Update: { stranded_at?: string | null };
        Relationships: [];
      };
      holding_checkins: {
        Row: {
          id: string;
          user_id: string;
          investment_option_id: string | null;
          value: number;
          checkin_month: string;
          stranded_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: { user_id: string; investment_option_id?: string | null; value: number; checkin_month: string };
        Update: { stranded_at?: string | null };
        Relationships: [];
      };
      leads: {
        Row: {
          id: string;
          email: string;
          source: string;
          utm_source: string | null;
          utm_medium: string | null;
          utm_campaign: string | null;
          user_agent: string | null;
          beehiiv_synced: boolean;
          name: string | null;
          created_at: string;
        };
        Insert: {
          email: string;
          name?: string | null;
          source?: string;
          utm_source?: string | null;
          utm_medium?: string | null;
          utm_campaign?: string | null;
          user_agent?: string | null;
          beehiiv_synced?: boolean;
        };
        Update: {
          beehiiv_synced?: boolean;
        };
        Relationships: [];
      };
      quiz_submissions: {
        Row: {
          id: string;
          token: string;
          name: string;
          email: string;
          answers: number[];
          scores: Record<string, number>;
          archetype: string;
          runner_up: string;
          quiz_version: number;
          utm_source: string | null;
          utm_medium: string | null;
          utm_campaign: string | null;
          user_agent: string | null;
          beehiiv_synced: boolean;
          created_at: string;
        };
        Insert: {
          name: string;
          email: string;
          answers: number[];
          scores: Record<string, number>;
          archetype: string;
          runner_up: string;
          quiz_version?: number;
          utm_source?: string | null;
          utm_medium?: string | null;
          utm_campaign?: string | null;
          user_agent?: string | null;
          beehiiv_synced?: boolean;
        };
        Update: {
          beehiiv_synced?: boolean;
        };
        Relationships: [];
      };
      content_sources: {
        Row: {
          id: string;
          user_id: string;
          kind: "granola" | "wispr" | "plaud" | "vault" | "url" | "upload" | "comment" | "scan" | "manual" | "competitor";
          external_id: string;
          title: string;
          url: string | null;
          occurred_at: string | null;
          status: "allowed" | "denied" | "pending" | "mined";
          requested_at: string | null;
          mined_at: string | null;
          meta: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          kind: "granola" | "wispr" | "plaud" | "vault" | "url" | "upload" | "comment" | "scan" | "manual" | "competitor";
          external_id: string;
          title?: string;
          url?: string | null;
          occurred_at?: string | null;
          status?: "allowed" | "denied" | "pending" | "mined";
          requested_at?: string | null;
          mined_at?: string | null;
          meta?: Json;
        };
        Update: {
          title?: string;
          url?: string | null;
          occurred_at?: string | null;
          status?: "allowed" | "denied" | "pending" | "mined";
          requested_at?: string | null;
          mined_at?: string | null;
          meta?: Json;
        };
        Relationships: [];
      };
      content_source_rules: {
        Row: {
          id: string;
          user_id: string;
          kind: "allow" | "deny";
          field: "title" | "participant";
          pattern: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          kind: "allow" | "deny";
          field: "title" | "participant";
          pattern: string;
        };
        Update: {
          kind?: "allow" | "deny";
          field?: "title" | "participant";
          pattern?: string;
        };
        Relationships: [];
      };
      content_ideas: {
        Row: {
          id: string;
          user_id: string;
          source_id: string | null;
          format: "reel" | "youtube" | "newsletter" | "story" | "x";
          title: string;
          hook: string;
          hook_alt: string | null;
          belief_attacked: string;
          value_to_listener: string;
          why_it_stops: string;
          outline: Json;
          quote: string;
          quote_ref: string;
          pillar: string;
          hook_type: string;
          chain_id: string | null;
          score: number;
          batch_date: string;
          status: "inbox" | "queued" | "rejected" | "posted" | "archived" | "gating" | "gate_failed";
          queue_rank: number | null;
          feedback_reason: string | null;
          feedback_at: string | null;
          clickup_task_id: string | null;
          obsidian_path: string | null;
          source_post_id: string | null;
          gate: Json | null;
          gate_original: Json | null;
          gate_attempts: number;
          ingest_batch: string | null;
          digest_posted_at: string | null;
          topic: string;
          inbox_since: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          source_id?: string | null;
          source_post_id?: string | null;
          format: "reel" | "youtube" | "newsletter" | "story" | "x";
          title: string;
          hook: string;
          hook_alt?: string | null;
          belief_attacked?: string;
          value_to_listener?: string;
          why_it_stops?: string;
          outline?: Json;
          quote?: string;
          quote_ref?: string;
          pillar?: string;
          topic?: string;
          inbox_since?: string | null;
          hook_type?: string;
          chain_id?: string | null;
          score?: number;
          batch_date?: string;
          status?: "inbox" | "queued" | "rejected" | "posted" | "archived" | "gating" | "gate_failed";
          queue_rank?: number | null;
          obsidian_path?: string | null;
          gate?: Json | null;
          gate_original?: Json | null;
          ingest_batch?: string | null;
        };
        Update: {
          hook?: string;
          hook_alt?: string | null;
          belief_attacked?: string;
          value_to_listener?: string;
          why_it_stops?: string;
          hook_type?: string;
          title?: string;
          outline?: Json;
          status?: "inbox" | "queued" | "rejected" | "posted" | "archived" | "gating" | "gate_failed";
          queue_rank?: number | null;
          feedback_reason?: string | null;
          feedback_at?: string | null;
          clickup_task_id?: string | null;
          score?: number;
          obsidian_path?: string | null;
          batch_date?: string;
          source_post_id?: string | null;
          gate?: Json | null;
          gate_original?: Json | null;
          gate_attempts?: number;
          digest_posted_at?: string | null;
          pillar?: string;
          topic?: string;
          inbox_since?: string | null;
        };
        Relationships: [];
      };
      content_drafts: {
        Row: {
          id: string;
          user_id: string;
          idea_id: string;
          version: number;
          stage: "raw" | "humanized" | "edited";
          body: string;
          lint: Json;
          model: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          idea_id: string;
          version: number;
          stage: "raw" | "humanized" | "edited";
          body?: string;
          lint?: Json;
          model?: string;
        };
        Update: {
          body?: string;
          lint?: Json;
          stage?: "raw" | "humanized" | "edited";
        };
        Relationships: [];
      };
      content_taste_rules: {
        Row: {
          id: string;
          user_id: string;
          rule: string;
          evidence_count: number;
          origin: "derived" | "manual";
          active: boolean;
          status: "proposed" | "active" | "off" | "rejected";
          proposal_id: string | null;
          note_ids: string[];
          last_evidence_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          rule: string;
          evidence_count?: number;
          origin?: "derived" | "manual";
          active?: boolean;
          status?: "proposed" | "active" | "off" | "rejected";
          proposal_id?: string | null;
          note_ids?: string[];
          last_evidence_at?: string | null;
        };
        Update: {
          rule?: string;
          evidence_count?: number;
          active?: boolean;
          status?: "proposed" | "active" | "off" | "rejected";
          proposal_id?: string | null;
          note_ids?: string[];
          last_evidence_at?: string | null;
        };
        Relationships: [];
      };
      content_taste_notes: {
        Row: {
          id: string;
          user_id: string;
          idea_id: string | null;
          chips: string[];
          text: string;
          source: "sharpen" | "pass";
          proposal_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          idea_id?: string | null;
          chips?: string[];
          text?: string;
          source: "sharpen" | "pass";
          proposal_id?: string | null;
        };
        Update: {
          proposal_id?: string | null;
        };
        Relationships: [];
      };
      content_sharpens: {
        Row: {
          id: string;
          user_id: string;
          idea_id: string;
          note_id: string | null;
          chips: string[];
          text: string;
          status: "pending" | "ready" | "failed" | "picked" | "discarded";
          options: Json;
          error: string;
          picked_index: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          idea_id: string;
          note_id?: string | null;
          chips?: string[];
          text?: string;
          status?: "pending" | "ready" | "failed" | "picked" | "discarded";
          options?: Json;
          error?: string;
          picked_index?: number | null;
        };
        Update: {
          status?: "pending" | "ready" | "failed" | "picked" | "discarded";
          options?: Json;
          error?: string;
          picked_index?: number | null;
        };
        Relationships: [];
      };
      content_taste_proposals: {
        Row: {
          id: string;
          user_id: string;
          status: "pending" | "ready" | "failed";
          kind: "auto" | "manual";
          error: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          status?: "pending" | "ready" | "failed";
          kind: "auto" | "manual";
          error?: string;
        };
        Update: {
          status?: "pending" | "ready" | "failed";
          error?: string;
        };
        Relationships: [];
      };
      content_voice: {
        Row: {
          id: string;
          user_id: string;
          profile_md: string;
          exemplars: Json;
          built_from: Json;
          built_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          profile_md?: string;
          exemplars?: Json;
          built_from?: Json;
          built_at?: string | null;
          updated_at?: string;
        };
        Update: {
          profile_md?: string;
          exemplars?: Json;
          built_from?: Json;
          built_at?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      content_posts: {
        Row: {
          id: string;
          user_id: string;
          idea_id: string | null;
          platform: "instagram" | "youtube" | "beehiiv" | "x";
          account: string;
          external_id: string;
          url: string;
          format: string;
          posted_at: string;
          hook_used: string;
          caption: string;
          pillar: string;
          hook_type: string;
          media_type: string;
          thumbnail_url: string;
          onscreen_text: string;
          message: string;
          cta_type: string;
          post_style: string;
          cover_face: boolean | null;
          cover_text: boolean | null;
          cover_number: boolean | null;
          hook_spoken: string;
          hook_onscreen: string;
          tag_confidence: Json;
          tag_locks: string[];
          tagged_at: string | null;
          topic: string;
          is_test: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          idea_id?: string | null;
          platform: "instagram" | "youtube" | "beehiiv" | "x";
          account?: string;
          external_id: string;
          url?: string;
          format?: string;
          posted_at?: string;
          hook_used?: string;
          caption?: string;
          pillar?: string;
          hook_type?: string;
          media_type?: string;
          thumbnail_url?: string;
          onscreen_text?: string;
          message?: string;
          cta_type?: string;
          post_style?: string;
          cover_face?: boolean | null;
          cover_text?: boolean | null;
          cover_number?: boolean | null;
          hook_spoken?: string;
          hook_onscreen?: string;
          tag_confidence?: Json;
          tag_locks?: string[];
          tagged_at?: string | null;
          topic?: string;
          is_test?: boolean;
        };
        Update: {
          account?: string;
          idea_id?: string | null;
          url?: string;
          format?: string;
          posted_at?: string;
          hook_used?: string;
          caption?: string;
          pillar?: string;
          hook_type?: string;
          media_type?: string;
          thumbnail_url?: string;
          onscreen_text?: string;
          message?: string;
          cta_type?: string;
          post_style?: string;
          cover_face?: boolean | null;
          cover_text?: boolean | null;
          cover_number?: boolean | null;
          hook_spoken?: string;
          hook_onscreen?: string;
          tag_confidence?: Json;
          tag_locks?: string[];
          tagged_at?: string | null;
          topic?: string;
          is_test?: boolean;
        };
        Relationships: [];
      };
      content_metrics: {
        Row: {
          id: string;
          user_id: string;
          post_id: string;
          captured_at: string;
          metrics: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          post_id: string;
          captured_at?: string;
          metrics?: Json;
        };
        Update: {
          metrics?: Json;
        };
        Relationships: [];
      };
      content_experiments: {
        Row: {
          id: string;
          user_id: string;
          idea_id: string;
          day: string;
          slot: number;
          kind: "proposed" | "moment" | "competitor";
          moment: string;
          variable: "hook_type" | "onscreen_text" | "cta_type" | "post_style" | "cover" | "message" | "topic" | "source";
          value: string;
          recipe: Json;
          reason: string;
          status: "open" | "posted" | "judged" | "unjudged" | "skipped" | "discarded";
          post_id: string | null;
          judge_at: string | null;
          verdict: "won" | "lost" | "flat" | null;
          judge_metrics: Json;
          judged_at: string | null;
          competitor_post_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          idea_id: string;
          day: string;
          slot: number;
          kind: "proposed" | "moment" | "competitor";
          moment?: string;
          variable: "hook_type" | "onscreen_text" | "cta_type" | "post_style" | "cover" | "message" | "topic" | "source";
          value: string;
          recipe?: Json;
          reason?: string;
          status?: "open" | "posted" | "judged" | "unjudged" | "skipped" | "discarded";
          post_id?: string | null;
          judge_at?: string | null;
          verdict?: "won" | "lost" | "flat" | null;
          judge_metrics?: Json;
          judged_at?: string | null;
          competitor_post_id?: string | null;
        };
        Update: {
          idea_id?: string;
          kind?: "proposed" | "moment" | "competitor";
          competitor_post_id?: string | null;
          slot?: number;
          moment?: string;
          variable?: "hook_type" | "onscreen_text" | "cta_type" | "post_style" | "cover" | "message" | "topic" | "source";
          value?: string;
          recipe?: Json;
          reason?: string;
          status?: "open" | "posted" | "judged" | "unjudged" | "skipped" | "discarded";
          post_id?: string | null;
          judge_at?: string | null;
          verdict?: "won" | "lost" | "flat" | null;
          judge_metrics?: Json;
          judged_at?: string | null;
        };
        Relationships: [];
      };
      content_creators: {
        Row: {
          id: string;
          user_id: string;
          platform: "instagram";
          username: string;
          status: "watching" | "removed" | "suggested" | "declined";
          decline_reason: string;
          suggested_at: string | null;
          decided_at: string | null;
          last_pulled_at: string | null;
          last_pull_status: "ready" | "failed" | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          platform?: "instagram";
          username: string;
          status?: "watching" | "removed" | "suggested" | "declined";
          decline_reason?: string;
          suggested_at?: string | null;
          decided_at?: string | null;
          last_pulled_at?: string | null;
          last_pull_status?: "ready" | "failed" | null;
        };
        Update: {
          status?: "watching" | "removed" | "suggested" | "declined";
          decline_reason?: string;
          suggested_at?: string | null;
          decided_at?: string | null;
          last_pulled_at?: string | null;
          last_pull_status?: "ready" | "failed" | null;
        };
        Relationships: [];
      };
      content_creator_candidates: {
        Row: {
          id: string;
          user_id: string;
          username: string;
          outcome: "gathered" | "sized" | "sampled" | "fit" | "suggested" | "out_of_band" | "unreadable" | "quiet" | "neither" | "low_confidence" | "matched_decline" | "no_room" | "lapsed";
          reason: string;
          found_via: string;
          followers: number | null;
          own_followers: number | null;
          bio: string;
          sample: Json;
          reader: "" | "daniel" | "stephen" | "neither";
          confidence: number | null;
          evidence: string[];
          popular_count: number;
          attempts: number;
          looked_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          username: string;
          outcome: "gathered" | "sized" | "sampled" | "fit" | "suggested" | "out_of_band" | "unreadable" | "quiet" | "neither" | "low_confidence" | "matched_decline" | "no_room" | "lapsed";
          reason?: string;
          found_via?: string;
          followers?: number | null;
          own_followers?: number | null;
          bio?: string;
          sample?: Json;
          reader?: "" | "daniel" | "stephen" | "neither";
          confidence?: number | null;
          evidence?: string[];
          popular_count?: number;
          attempts?: number;
          looked_at?: string;
        };
        Update: {
          outcome?: "gathered" | "sized" | "sampled" | "fit" | "suggested" | "out_of_band" | "unreadable" | "quiet" | "neither" | "low_confidence" | "matched_decline" | "no_room" | "lapsed";
          reason?: string;
          found_via?: string;
          followers?: number | null;
          own_followers?: number | null;
          bio?: string;
          sample?: Json;
          reader?: "" | "daniel" | "stephen" | "neither";
          confidence?: number | null;
          evidence?: string[];
          popular_count?: number;
          attempts?: number;
          looked_at?: string;
        };
        Relationships: [];
      };
      content_discovery_runs: {
        Row: {
          id: string;
          user_id: string;
          week_start: string;
          kind: "gather" | "size" | "sample";
          apify_run_id: string;
          usernames: string[];
          status: "pending" | "ready" | "failed";
          error: string;
          cap_usd: number;
          cost_usd: number | null;
          own_followers: number | null;
          items: number | null;
          started_at: string;
          finished_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          week_start: string;
          kind: "gather" | "size" | "sample";
          apify_run_id?: string;
          usernames?: string[];
          status?: "pending" | "ready" | "failed";
          error?: string;
          cap_usd: number;
          cost_usd?: number | null;
          own_followers?: number | null;
          items?: number | null;
          started_at?: string;
          finished_at?: string | null;
        };
        Update: {
          apify_run_id?: string;
          usernames?: string[];
          status?: "pending" | "ready" | "failed";
          error?: string;
          cap_usd?: number;
          cost_usd?: number | null;
          own_followers?: number | null;
          items?: number | null;
          finished_at?: string | null;
        };
        Relationships: [];
      };
      content_discovery_calls: {
        Row: {
          id: string;
          user_id: string;
          trigger: "cron" | "routine" | "button";
          note: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          trigger: "cron" | "routine" | "button";
          note?: string;
          created_at?: string;
        };
        Update: {
          note?: string;
        };
        Relationships: [];
      };
      content_competitor_posts: {
        Row: {
          id: string;
          user_id: string;
          creator_id: string;
          shortcode: string;
          url: string;
          posted_at: string;
          caption: string;
          views: number | null;
          likes: number | null;
          comments: number | null;
          duration_seconds: number | null;
          thumbnail_url: string | null;
          pulled_at: string;
          hook_type: string;
          onscreen_text: string;
          cover_face: boolean | null;
          cover_text: boolean | null;
          cover_number: boolean | null;
          cta_type: string;
          post_style: string;
          message: string;
          hook_text: string;
          tag_confidence: Json;
          tagged_at: string | null;
          pushes_belief: string | null;
          format_note: string | null;
          briefed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          creator_id: string;
          shortcode: string;
          url: string;
          posted_at: string;
          caption?: string;
          views?: number | null;
          likes?: number | null;
          comments?: number | null;
          duration_seconds?: number | null;
          thumbnail_url?: string | null;
          pulled_at?: string;
          hook_type?: string;
          onscreen_text?: string;
          cover_face?: boolean | null;
          cover_text?: boolean | null;
          cover_number?: boolean | null;
          cta_type?: string;
          post_style?: string;
          message?: string;
          hook_text?: string;
          tag_confidence?: Json;
          tagged_at?: string | null;
          pushes_belief?: string | null;
          format_note?: string | null;
          briefed_at?: string | null;
        };
        Update: {
          caption?: string;
          views?: number | null;
          likes?: number | null;
          comments?: number | null;
          duration_seconds?: number | null;
          thumbnail_url?: string | null;
          pulled_at?: string;
          hook_type?: string;
          onscreen_text?: string;
          cover_face?: boolean | null;
          cover_text?: boolean | null;
          cover_number?: boolean | null;
          cta_type?: string;
          post_style?: string;
          message?: string;
          hook_text?: string;
          tag_confidence?: Json;
          tagged_at?: string | null;
          pushes_belief?: string | null;
          format_note?: string | null;
          briefed_at?: string | null;
        };
        Relationships: [];
      };
      content_competitor_runs: {
        Row: {
          id: string;
          user_id: string;
          apify_run_id: string;
          usernames: string[];
          status: "pending" | "ready" | "failed";
          error: string;
          started_at: string;
          finished_at: string | null;
          cost_usd: number | null;
          items: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          apify_run_id: string;
          usernames?: string[];
          status?: "pending" | "ready" | "failed";
          error?: string;
          started_at?: string;
          finished_at?: string | null;
          cost_usd?: number | null;
          items?: number | null;
        };
        Update: {
          status?: "pending" | "ready" | "failed";
          error?: string;
          finished_at?: string | null;
          cost_usd?: number | null;
          items?: number | null;
        };
        Relationships: [];
      };
      content_today_runs: {
        Row: {
          id: string;
          user_id: string;
          day: string;
          kind: "cron" | "swap" | "moment" | "makenow";
          status: "pending" | "ready" | "failed";
          experiment_id: string | null;
          error: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          day: string;
          kind: "cron" | "swap" | "moment" | "makenow";
          status?: "pending" | "ready" | "failed";
          experiment_id?: string | null;
          error?: string;
        };
        Update: {
          status?: "pending" | "ready" | "failed";
          experiment_id?: string | null;
          error?: string;
        };
        Relationships: [];
      };
      content_recreations: {
        Row: {
          id: string;
          user_id: string;
          source_post_id: string;
          mode: "same-recipe" | "adjacent";
          status: "pending" | "ready" | "failed" | "picked" | "discarded";
          options: Json;
          error: string;
          picked_index: number | null;
          idea_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          source_post_id: string;
          mode: "same-recipe" | "adjacent";
          status?: "pending" | "ready" | "failed" | "picked" | "discarded";
          options?: Json;
          error?: string;
          picked_index?: number | null;
          idea_id?: string | null;
        };
        Update: {
          status?: "pending" | "ready" | "failed" | "picked" | "discarded";
          options?: Json;
          error?: string;
          picked_index?: number | null;
          idea_id?: string | null;
        };
        Relationships: [];
      };
      content_topics: {
        Row: {
          id: string;
          user_id: string;
          slug: string;
          label: string;
          pillar: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          slug: string;
          label: string;
          pillar: string;
        };
        Update: {
          label?: string;
          pillar?: string;
        };
        Relationships: [];
      };
      content_focus: {
        Row: {
          id: string;
          user_id: string;
          kind: "double_down" | "skip";
          dimension: "hook_type" | "topic";
          value: string;
          won: number;
          lost: number;
          flat: number;
          total: number;
          source: "review" | "test";
          review_week: string | null;
          starts_on: string;
          ends_on: string | null;
          lifted_at: string | null;
          protected_until: string | null;
          created_at: string;
        };
        Insert: {
          user_id: string;
          kind: "double_down" | "skip";
          dimension: "hook_type" | "topic";
          value: string;
          won?: number;
          lost?: number;
          flat?: number;
          total?: number;
          source?: "review" | "test";
          review_week?: string | null;
          starts_on: string;
          ends_on?: string | null;
          lifted_at?: string | null;
          protected_until?: string | null;
        };
        Update: {
          won?: number;
          lost?: number;
          flat?: number;
          total?: number;
          ends_on?: string | null;
          lifted_at?: string | null;
          protected_until?: string | null;
        };
        Relationships: [];
      };
      content_tests: {
        Row: {
          id: string;
          user_id: string;
          kind: "opening" | "card" | "topic" | null;
          variable: "hook_type" | "onscreen_text" | "topic" | null;
          value_a: string | null;
          value_b: string | null;
          held: Json;
          rule: number | null;
          question: string;
          reason: string;
          why: string;
          notes: Json;
          status: "proposing" | "open" | "judged" | "skipped" | "not_run" | "failed";
          trigger: "routine" | "button";
          dropped: Json;
          error: string;
          skip_reason: string;
          verdict: "a" | "b" | "none" | null;
          verdict_line: string;
          conclusion: string;
          opened_at: string | null;
          judged_at: string | null;
          effects_at: string | null;
          closed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          kind?: "opening" | "card" | "topic" | null;
          variable?: "hook_type" | "onscreen_text" | "topic" | null;
          value_a?: string | null;
          value_b?: string | null;
          held?: Json;
          rule?: number | null;
          question?: string;
          reason?: string;
          why?: string;
          notes?: Json;
          status?: "proposing" | "open" | "judged" | "skipped" | "not_run" | "failed";
          trigger: "routine" | "button";
          dropped?: Json;
          error?: string;
          skip_reason?: string;
          verdict?: "a" | "b" | "none" | null;
          verdict_line?: string;
          conclusion?: string;
          opened_at?: string | null;
          judged_at?: string | null;
          effects_at?: string | null;
          closed_at?: string | null;
        };
        Update: {
          kind?: "opening" | "card" | "topic" | null;
          variable?: "hook_type" | "onscreen_text" | "topic" | null;
          value_a?: string | null;
          value_b?: string | null;
          held?: Json;
          rule?: number | null;
          question?: string;
          reason?: string;
          why?: string;
          notes?: Json;
          status?: "proposing" | "open" | "judged" | "skipped" | "not_run" | "failed";
          dropped?: Json;
          error?: string;
          skip_reason?: string;
          verdict?: "a" | "b" | "none" | null;
          verdict_line?: string;
          conclusion?: string;
          opened_at?: string | null;
          judged_at?: string | null;
          effects_at?: string | null;
          closed_at?: string | null;
        };
        Relationships: [];
      };
      content_test_versions: {
        Row: {
          id: string;
          user_id: string;
          test_id: string;
          label: "a" | "b";
          value: string;
          idea_id: string | null;
          hook: string;
          card_text: string;
          outline: Json;
          gate: Json;
          post_id: string | null;
          link: string;
          typed_views: number | null;
          typed_saves: number | null;
          typed_shares: number | null;
          views_24h: number | null;
          saves_24h: number | null;
          shares_24h: number | null;
          read_at: string | null;
          promote: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          test_id: string;
          label: "a" | "b";
          value?: string;
          idea_id?: string | null;
          hook?: string;
          card_text?: string;
          outline?: Json;
          gate?: Json;
          post_id?: string | null;
          link?: string;
          typed_views?: number | null;
          typed_saves?: number | null;
          typed_shares?: number | null;
          views_24h?: number | null;
          saves_24h?: number | null;
          shares_24h?: number | null;
          read_at?: string | null;
          promote?: boolean;
        };
        Update: {
          value?: string;
          idea_id?: string | null;
          hook?: string;
          card_text?: string;
          outline?: Json;
          gate?: Json;
          post_id?: string | null;
          link?: string;
          typed_views?: number | null;
          typed_saves?: number | null;
          typed_shares?: number | null;
          views_24h?: number | null;
          saves_24h?: number | null;
          shares_24h?: number | null;
          read_at?: string | null;
          promote?: boolean;
        };
        Relationships: [];
      };
      content_account_stats: {
        Row: {
          user_id: string;
          platform: "instagram";
          account: string;
          day: string;
          followers: number;
          created_at: string;
        };
        Insert: {
          user_id: string;
          platform: "instagram";
          account: string;
          day: string;
          followers: number;
        };
        Update: {
          account?: string;
          followers?: number;
        };
        Relationships: [];
      };
      content_reviews: {
        Row: {
          id: string;
          user_id: string;
          week_start: string;
          narrative_md: string;
          double_down: Json;
          stop: Json;
          best_times: Json;
          plan: Json;
          replies_owed: Json;
          review: Json;
          built_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          week_start: string;
          narrative_md?: string;
          double_down?: Json;
          stop?: Json;
          best_times?: Json;
          plan?: Json;
          replies_owed?: Json;
          review?: Json;
          built_at?: string | null;
        };
        Update: {
          narrative_md?: string;
          double_down?: Json;
          stop?: Json;
          best_times?: Json;
          plan?: Json;
          replies_owed?: Json;
          review?: Json;
          built_at?: string | null;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      save_amplicon_split: {
        Args: { p_amplicon_id: string; p_allocations: Json };
        Returns: string;
      };
      content_store_draft: {
        Args: {
          p_user_id: string;
          p_idea_id: string;
          p_raw: string;
          p_humanized: string;
          p_lint: Json;
          p_model: string;
          p_obsidian_path: string;
          p_redo: boolean;
        };
        Returns: undefined;
      };
      content_apply_taste_proposal: {
        Args: {
          p_user: string;
          p_proposal: string;
          p_inserts: Json;
          p_evidence: Json;
          p_notes: string[];
          p_at: string;
        };
        Returns: undefined;
      };
    };
    Enums: Record<string, never>;
  };
};

export type Amplicon = Database["public"]["Tables"]["amplicons"]["Row"];
export type AmpliconInsert = Database["public"]["Tables"]["amplicons"]["Insert"];
export type AmpliconUpdate = Database["public"]["Tables"]["amplicons"]["Update"];
export type LoC = Database["public"]["Tables"]["locs"]["Row"];
export type LoCInsert = Database["public"]["Tables"]["locs"]["Insert"];
export type LoCUpdate = Database["public"]["Tables"]["locs"]["Update"];
export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"];
export type Projection = Database["public"]["Tables"]["projections"]["Row"];
export type ProjectionInsert = Database["public"]["Tables"]["projections"]["Insert"];
export type ProjectionUpdate = Database["public"]["Tables"]["projections"]["Update"];
export type Lead = Database["public"]["Tables"]["leads"]["Row"];
export type LeadInsert = Database["public"]["Tables"]["leads"]["Insert"];
export type QuizSubmission = Database["public"]["Tables"]["quiz_submissions"]["Row"];
export type ContentSource = Database["public"]["Tables"]["content_sources"]["Row"];
export type ContentSourceInsert = Database["public"]["Tables"]["content_sources"]["Insert"];
export type ContentSourceRule = Database["public"]["Tables"]["content_source_rules"]["Row"];
export type ContentIdea = Database["public"]["Tables"]["content_ideas"]["Row"];
export type ContentIdeaInsert = Database["public"]["Tables"]["content_ideas"]["Insert"];
export type ContentIdeaUpdate = Database["public"]["Tables"]["content_ideas"]["Update"];
export type ContentDraft = Database["public"]["Tables"]["content_drafts"]["Row"];
export type ContentTasteRule = Database["public"]["Tables"]["content_taste_rules"]["Row"];
export type ContentVoice = Database["public"]["Tables"]["content_voice"]["Row"];
export type ContentPost = Database["public"]["Tables"]["content_posts"]["Row"];
export type ContentPostInsert = Database["public"]["Tables"]["content_posts"]["Insert"];
export type ContentMetric = Database["public"]["Tables"]["content_metrics"]["Row"];
export type ContentReview = Database["public"]["Tables"]["content_reviews"]["Row"];
export type ContentTopic = Database["public"]["Tables"]["content_topics"]["Row"];
export type ContentFocus = Database["public"]["Tables"]["content_focus"]["Row"];
export type ContentFocusInsert = Database["public"]["Tables"]["content_focus"]["Insert"];
export type ContentAccountStat = Database["public"]["Tables"]["content_account_stats"]["Row"];
export type DashboardProjectionSettingsRow = Database["public"]["Tables"]["dashboard_projection_settings"]["Row"];
export type DashboardProjectionSettingsInsert = Database["public"]["Tables"]["dashboard_projection_settings"]["Insert"];
export type InvestmentOptionRow = Database["public"]["Tables"]["investment_options"]["Row"];
export type InvestmentOptionVersionRow = Database["public"]["Tables"]["investment_option_versions"]["Row"];
export type AmpliconSplitRow = Database["public"]["Tables"]["amplicon_splits"]["Row"];
export type AmpliconAllocationRow = Database["public"]["Tables"]["amplicon_allocations"]["Row"];
export type FundMoveRow = Database["public"]["Tables"]["fund_moves"]["Row"];
export type HoldingCheckinRow = Database["public"]["Tables"]["holding_checkins"]["Row"];
