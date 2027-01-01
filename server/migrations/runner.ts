import { pool } from "../db";
import { seedChartOfAccounts, ensureCurrentPeriod } from "./seed_chart_of_accounts";
import * as migration001 from "./001_accounting_foundation";
import * as migration002 from "./002_invoices";
import * as migration003 from "./003_vendors_purchases";
import * as migration004 from "./004_ai_memory";
import * as migration005 from "./005_performance_indexes";
import * as migration007 from "./007_multi_branch_managers";
import * as migration008 from "./008_visit_permissions";
import * as migration009 from "./009_session_tracking";
import * as migration010 from "./010_grant_admin_session_permissions";
import * as migration011 from "./011_visit_soft_delete_and_forensic";
import * as migration012 from "./012_follow_up_calls";
import * as migration013 from "./013_prosthetic_manufacturing";
import * as migration014 from "./014_user_password_plain";
import * as migration015 from "./015_expert_capability";
import * as migration016 from "./016_work_order_purpose";
import * as migration017 from "./017_patient_cases";
import * as migration018 from "./018_can_add_expenses";
import * as migration019 from "./019_sync_patient_cases";
import * as migration020 from "./020_case_integrity";
import * as migration021 from "./021_order_uniqueness_and_visit_repair";
import * as migration022 from "./022_maintenance_stage_repair";
import * as migration023 from "./023_maintenance_visit_case_repair";
import * as migration024 from "./024_visit_notes_classification";
import * as migration025 from "./025_revert_visit_notes_classification";
import * as migration026 from "./026_expense_categories";
import * as migration027 from "./027_expense_section";
import * as migration028 from "./028_medical_exams";
import * as migration029 from "./029_exam_prescription";
import * as migration030 from "./030_exam_revisions_and_cost";
import * as migration031 from "./031_repair_phantom_device_cases";
import * as migration032 from "./032_unconfirm_exam_costs";
import * as migration033 from "./033_cost_entries_ledger";
import * as migration034 from "./034_backfill_session_cost_dates";
import * as migration035 from "./035_exam_proposed_expert";
import * as migration036 from "./036_physio_session_plan";
import * as migration037 from "./037_repair_poisoned_physio_plans";
import * as migration038 from "./038_payment_links";
import * as migration039 from "./039_referral_sub_source";
import * as migration040 from "./040_submission_tokens";
import * as migration041 from "./041_repair_case_cost_gap";
import * as migration042 from "./042_repair_phantom_amputee_flag";
import * as migration043 from "./043_patient_phone_normalization";
import * as migration044 from "./044_patient_events";
import * as migration045 from "./045_manufacturing_simplified_stages";
import * as migration046 from "./046_manufacturing_legacy_catchup";
import * as migration047 from "./047_patient_communication_identity";
import * as migration048 from "./048_patient_notification_outbox";
import * as migration049 from "./049_patient_device_episodes";
import * as migration050 from "./050_device_episode_backfill";
import * as migration051 from "./051_device_order_purpose_uniqueness";
import * as migration052 from "./052_patient_public_code";
import * as migration053 from "./053_post_exam_followup";
import * as migration054 from "./054_patient_search_index";
import * as migration055 from "./055_medical_review_requests";
import * as migration056 from "./056_cost_entry_department";
import * as migration057 from "./057_commercial_price";
import * as migration058 from "./058_service_discounts";
import * as migration059 from "./059_reception_initial_price";
import * as migration060 from "./060_prosthetic_parts";
import * as migration061 from "./061_exam_cancellation";
import * as migration062 from "./062_whatsapp_notification_consent";
import * as migration063 from "./063_sold_device_identity_repair";
import * as migration064 from "./064_administrative_reversal";
import * as migration065 from "./065_service_path_and_prior_history";
import * as migration066 from "./066_exam_commercial_ownership";
import * as migration067 from "./067_pending_service_charges";
import * as migration068 from "./068_patient_trash";
import * as migration069 from "./069_maintenance_commercial_terms";
import * as migration070 from "./070_component_sale_commercial_terms";
import * as migration071 from "./071_financial_correction_requests";
import * as migration072 from "./072_return_to_purchase";
import * as migration073 from "./073_parallel_device_operations";
import * as migration074 from "./074_medical_exam_idempotency";
import * as migration075 from "./075_ai_knowledge";
import * as migration076 from "./076_employee_training";
import * as migration077 from "./077_episode_awaiting_since";
import * as migration078 from "./078_medical_exams_episode_index";
import * as migration079 from "./079_review_request_cancelled";
import * as migration080 from "./080_patient_branch_access";
import * as migration081 from "./081_followup_decision_cancelled";
import * as migration082 from "./082_concurrent_maintenance_orders";
import * as migration083 from "./083_maintenance_warranty";
import * as migration084 from "./084_ai_chat_conversations";
import * as migration085 from "./085_owner_profile_knowledge";
import * as migration086 from "./086_owner_profile_scope";
import * as migration087 from "./087_gift_plan_provenance";
import * as migration088 from "./088_sync_medical_condition";
import * as migration089 from "./089_delete_patients_switch";
import * as migration090 from "./090_manager_switches_govern";
import * as migration091 from "./091_warranty_without_price";
import * as migration092 from "./092_patient_telegram_relaunch";
import * as migration093 from "./093_patient_card";
import * as migration094 from "./094_branch_temporarily_closed";
import * as migration095 from "./095_staff_telegram_notifications";
import * as migration096 from "./096_maintenance_followup";
import * as migration097 from "./097_trial_socket";
import * as migration098 from "./098_cash_book";
import * as migration099 from "./099_dr_box";
import * as migration100 from "./100_dr_box_opening";
import * as migration101 from "./101_cash_book_prints";
import * as migration102 from "./102_money_correction_requests";
import * as migration103 from "./103_document_files";
import * as migration104 from "./104_physio_roles";
import * as migration105 from "./105_extra_roles";
import * as migration106 from "./106_physio_protocols";
import * as migration107 from "./107_physio_protocol_seed";
import * as migration108 from "./108_physio_protocol_english";
import * as migration109 from "./109_physio_plans";
import * as migration110 from "./110_physio_plan_notify_prefs";
import * as migration111 from "./111_physio_plan_sessions";
import * as migration112 from "./112_physio_plan_suggestions";
import * as migration113 from "./113_physio_assessments";
import * as migration114 from "./114_intake_sheet";
import * as migration115 from "./115_device_sale_specs";
import * as migration116 from "./116_episode_extra_components";
import * as migration117 from "./117_ready_part_sale";
import * as migration118 from "./118_physio_exercise_library";
import * as migration119 from "./119_physio_lbp_chronic_detail";
import * as migration120 from "./120_physio_plan_self_activation";
import * as migration121 from "./121_physio_initial_assessment";
import * as migration122 from "./122_physio_centre_use";
import * as migration123 from "./123_physio_sessions_and_plan_phases";
import * as migration124 from "./124_physio_lbp_acute_detail";
import * as migration125 from "./125_physio_neck_pain_detail";
import * as migration126 from "./126_physio_knee_oa_detail";
import * as migration127 from "./127_cash_book_reserves";
import * as migration128 from "./128_physio_subacromial_detail";
import * as migration129 from "./129_physio_stroke_subacute_detail";
import * as migration130 from "./130_physio_ankle_sprain_detail";
import * as migration131 from "./131_physio_shockwave_settings";
import * as migration132 from "./132_physio_plan_measures";
import * as migration133 from "./133_staff_greeting";
import * as migration134 from "./134_physio_session_exercises";
import * as migration135 from "./135_physio_prosthetic_gait_detail";
import * as migration136 from "./136_physio_preprosthetic_detail";
import * as migration137 from "./137_physio_upper_limb_amputation_detail";
import * as migration138 from "./138_physio_tka_detail";
import * as migration139 from "./139_physio_supervisor_checklist";
import * as migration140 from "./140_physio_tha_detail";
import * as migration141 from "./141_physio_tha_image_captions";
import * as migration142 from "./142_installments";
import * as migration143 from "./143_physio_plantar_heel_detail";
import * as migration144 from "./144_physio_heel_image_captions";
import * as migration145 from "./145_physio_sciatica_detail";
import * as migration146 from "./146_sidebar_order";
import * as migration147 from "./147_shared_phone";
import * as migration148 from "./148_shared_phone_index";
import * as migration149 from "./149_physio_frozen_shoulder_detail";
import * as migration150 from "./150_physio_frozen_shoulder_hbb_direction";
import * as migration151 from "./151_physio_cervical_radiculopathy_detail";
import * as migration152 from "./152_physio_lateral_elbow_detail";
import * as migration153 from "./153_physio_lumbar_stenosis_detail";
import * as migration154 from "./154_physio_exam_request";
import * as migration155 from "./155_physio_patellofemoral_detail";
import * as migration156 from "./156_physio_hip_oa_detail";
import * as migration157 from "./157_physio_stroke_chronic_detail";
import * as migration158 from "./158_physio_meniscal_detail";
import * as migration159 from "./159_physio_acl_reconstruction_detail";
import * as migration160 from "./160_physio_prayer_image_captions";
import * as migration161 from "./161_physio_carpal_tunnel_detail";
import * as migration162 from "./162_physio_distal_radius_detail";
import * as migration163 from "./163_physio_bells_palsy_detail";
import * as migration164 from "./164_physio_ouh_images_replaced";
import * as migration165 from "./165_physio_images_restored";
import * as migration166 from "./166_physio_cerebral_palsy_detail";
import * as migration167 from "./167_physio_sci_incomplete_detail";
import * as migration168 from "./168_physio_osteoporosis_falls_detail";
import * as migration169 from "./169_physio_rheumatoid_arthritis_detail";
import * as migration170 from "./170_physio_scoliosis_ais_detail";
import * as migration171 from "./171_physio_lymphedema_detail";
import * as migration172 from "./172_physio_fibromyalgia_detail";
import * as migration173 from "./173_physio_axial_spa_detail";
import * as migration174 from "./174_physio_parkinsons_detail";
import * as migration175 from "./175_physio_torticollis_cmt_detail";
import * as migration176 from "./176_physio_brachial_plexus_birth_detail";
import * as migration177 from "./177_physio_jia_detail";
import * as migration178 from "./178_physio_rotator_cuff_repair_detail";
import * as migration179 from "./179_physio_calcific_shoulder_detail";
import * as migration180 from "./180_physio_achilles_tendinopathy_detail";
import * as migration181 from "./181_physio_exercise_region_face";
import * as migration182 from "./182_physio_hand_oa_detail";
import * as migration183 from "./183_physio_whiplash_detail";
import * as migration184 from "./184_physio_multiple_sclerosis_detail";
import * as migration185 from "./185_physio_last_three_image_captions";
import * as migration186 from "./186_physio_protocol_references_restore";
import * as migration187 from "./187_backdate_visits_permission";
import * as migration188 from "./188_freeze_legacy_physio_counts";
import * as migration189 from "./189_reserve_withdrawal_requests";
import * as migration190 from "./190_reserve_withdrawals_multiple_pending";
import * as migration191 from "./191_patient_refund_requests";
import * as migration192 from "./192_hospital_ratio_deliveries";
import * as migration193 from "./193_refund_returned_sessions";
import * as migration194 from "./194_order_cancel_request";
import * as migration195 from "./195_refund_form_fields";
import * as migration196 from "./196_greeting_attribution_indexes";
import * as migration197 from "./197_today_summary_permission";
import * as migration198 from "./198_physio_exam_red_flag_reviews";
import * as migration199 from "./199_physio_agent_jobs";
import * as migration200 from "./200_physio_plan_versions";
import * as migration201 from "./201_physio_plan_part_assignment";
import * as migration202 from "./202_physio_exam_drafts";
import * as migration203 from "./203_physio_agent_cost_by_month";
import * as migration204 from "./204_bionic_ai_access";
import * as migration205 from "./205_physio_agent_cost_by_day";
import * as migration206 from "./206_payment_correction_requester";
import * as migration207 from "./207_case_cost_correction_requests";
import * as migration208 from "./208_payment_switch_unified";
import * as migration209 from "./209_physio_parallel_plan_permit";
import * as migration210 from "./210_physio_plan_sheets_acks";
import * as migration211 from "./211_staff_inbox";
import * as migration212 from "./212_staff_push_subscriptions";
import * as migration213 from "./213_ai_access_supervisor";
import * as migration214 from "./214_physio_shockwave_centre_settings";
import * as migration215 from "./215_staff_inbox_branch_name";
import * as migration216 from "./216_staff_inbox_branch_null_index";
import * as migration217 from "./217_payment_gift_of_payment";
import * as migration218 from "./218_live_physio_income_permission";
import * as migration219 from "./219_plan_exercise_adapted_text";
import * as migration220 from "./220_physio_agent_fast_path";
import * as migration221 from "./221_plan_device_visit_range";
import * as migration222 from "./222_plan_exercise_structured_dose";
import * as migration223 from "./223_physio_agent_job_timing";
import * as migration224 from "./224_patient_portal";
import * as migration225 from "./225_payment_created_by";
import * as migration226 from "./226_appointment_series";
import * as migration227 from "./227_staff_login_attempts";
import * as migration228 from "./228_patient_phone_suffix_index";
import * as migration229 from "./229_day_range_indexes";
import * as migration230 from "./230_patient_broadcasts";
import * as migration231 from "./231_physio_exam_attachments";
import * as migration232 from "./232_physio_exam_attachment_approval";
import * as migration233 from "./233_physio_device_modes_split";
import * as migration234 from "./234_physio_exercise_movement_tags";
import * as migration235 from "./235_physio_device_modes_borderline";
import * as migration236 from "./236_physio_device_settings_text";
import * as migration237 from "./237_appointment_reminder_settings";
import * as migration238 from "./238_physio_opus_protocol_saved_notify";
import * as migration239 from "./239_hospital_custody";
import * as migration240 from "./240_custody_refund_share";
import * as migration241 from "./241_qi_cards";
import * as migration242 from "./242_manager_approval_requests";
import * as migration243 from "./243_new_patient_inbox_event";
import * as migration244 from "./244_socket_remake_requests";
import * as migration245 from "./245_order_cancel_request_notify";
import * as migration246 from "./246_expert_late_cap";
import * as migration247 from "./247_work_history_transfer_experts";
import * as migration248 from "./248_payment_restores_deleted";
import * as migration249 from "./249_approval_escalations";
import * as migration250 from "./250_invoices_follow_file";
import * as migration251 from "./251_custody_change_requests";
import * as migration252 from "./252_custody_late_send";
import * as migration253 from "./253_supervisor_action_requests";
import * as migration254 from "./254_backup_failed_notify";

/**
 * Migration Runner
 *
 * Runs SQL migrations on app startup. Each migration is tracked in the
 * _migrations table to ensure it runs only once. All migrations must be
 * idempotent (use IF NOT EXISTS) as a safety net.
 *
 * Migrations are statically imported so they get bundled into the production
 * CJS output — no filesystem reads at runtime, no dependence on import.meta.
 *
 * Safety:
 * - Does not drop or alter existing data
 * - Tracks applied migrations in _migrations table
 * - Fails safely with a logged error; does not crash the app
 */

interface Migration {
  name: string;
  sql: string;
}

// Ordered list of migrations. Add new ones at the end.
// The one exception: migration181 runs before migration163 — it widens the region CHECK that 163 needs (§4.fl);
// on production 163 failed on it and every migration after it waited.
const migrations: Migration[] = [migration001, migration002, migration003, migration004, migration005, migration007, migration008, migration009, migration010, migration011, migration012, migration013, migration014, migration015, migration016, migration017, migration018, migration019, migration020, migration021, migration022, migration023, migration024, migration025, migration026, migration027, migration028, migration029, migration030, migration031, migration032, migration033, migration034, migration035, migration036, migration037, migration038, migration039, migration040, migration041, migration042, migration043, migration044, migration045, migration046, migration047, migration048, migration049, migration050, migration051, migration052, migration053, migration054, migration055, migration056, migration057, migration058, migration059, migration060, migration061, migration062, migration063, migration064, migration065, migration066, migration067, migration068, migration069, migration070, migration071, migration072, migration073, migration074, migration075, migration076, migration077, migration078, migration079, migration080, migration081, migration082, migration083, migration084, migration085, migration086, migration087, migration088, migration089, migration090, migration091, migration092, migration093, migration094, migration095, migration096, migration097, migration098, migration099, migration100, migration101, migration102, migration103, migration104, migration105, migration106, migration107, migration108, migration109, migration110, migration111, migration112, migration113, migration114, migration115, migration116, migration117, migration118, migration119, migration120, migration121, migration122, migration123, migration124, migration125, migration126, migration127, migration128, migration129, migration130, migration131, migration132, migration133, migration134, migration135, migration136, migration137, migration138, migration139, migration140, migration141, migration142, migration143, migration144, migration145, migration146, migration147, migration148, migration149, migration150, migration151, migration152, migration153, migration154, migration155, migration156, migration157, migration158, migration159, migration160, migration161, migration162, migration181, migration163, migration164, migration165, migration166, migration167, migration168, migration169, migration170, migration171, migration172, migration173, migration174, migration175, migration176, migration177, migration178, migration179, migration180, migration182, migration183, migration184, migration185, migration186, migration187, migration188, migration189, migration190, migration191, migration192, migration193, migration194, migration195, migration196, migration197, migration198, migration199, migration200, migration201, migration202, migration203, migration204, migration205, migration206, migration207, migration208, migration209, migration210, migration211, migration212, migration213, migration214, migration215, migration216, migration217, migration218, migration219, migration220, migration221, migration222, migration223, migration224, migration225, migration226, migration227, migration228, migration229, migration230, migration231, migration232, migration233, migration234, migration235, migration236, migration237, migration238, migration239, migration240, migration241, migration242, migration243, migration244, migration245, migration246, migration247, migration248, migration249, migration250, migration251, migration252, migration253, migration254];

async function runSqlMigration(migration: Migration): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(migration.sql);
    await client.query(
      "INSERT INTO _migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING",
      [migration.name]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function ensureMigrationsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

async function isMigrationApplied(name: string): Promise<boolean> {
  const result = await pool.query(
    "SELECT 1 FROM _migrations WHERE name = $1 LIMIT 1",
    [name]
  );
  return result.rowCount !== null && result.rowCount > 0;
}

export async function runMigrations(): Promise<void> {
  try {
    await ensureMigrationsTable();

    console.log(`[migrations] found ${migrations.length} migration(s)`);

    for (const migration of migrations) {
      const already = await isMigrationApplied(migration.name);

      if (already) {
        console.log(`[migrations] skip ${migration.name} (already applied)`);
        continue;
      }

      console.log(`[migrations] applying ${migration.name} ...`);
      await runSqlMigration(migration);
      console.log(`[migrations] applied ${migration.name}`);
    }

    console.log("[migrations] seeding chart of accounts...");
    const seedResult = await seedChartOfAccounts();
    console.log(
      `[migrations] chart of accounts: ${seedResult.created} created, ${seedResult.skipped} skipped`
    );

    console.log("[migrations] ensuring current accounting period...");
    await ensureCurrentPeriod();

    console.log("[migrations] all migrations applied successfully");
  } catch (err) {
    console.error("[migrations] FAILED:", err);
    // Don't crash the app — legacy systems continue to work.
  }
}
