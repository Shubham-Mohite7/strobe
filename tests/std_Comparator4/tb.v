module tb;
  reg [3:0] a, b;
  wire eq, gt, lt;
  reg exp_eq, exp_gt, exp_lt;
  integer i, j, errors;

  std_Comparator4 dut (
    .A0(a[0]), .A1(a[1]), .A2(a[2]), .A3(a[3]),
    .B0(b[0]), .B1(b[1]), .B2(b[2]), .B3(b[3]),
    .A_Eq_B(eq), .A_Gt_B(gt), .A_Lt_B(lt)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 16; i = i + 1) begin
      for (j = 0; j < 16; j = j + 1) begin
        a = i[3:0];
        b = j[3:0];
        #1;
        exp_eq = (a == b);
        exp_gt = (a > b);
        exp_lt = (a < b);
        if ({eq, gt, lt} !== {exp_eq, exp_gt, exp_lt}) begin
          errors = errors + 1;
          $display("FAIL: A=%0d B=%0d expected eq=%b gt=%b lt=%b, got eq=%b gt=%b lt=%b",
                   a, b, exp_eq, exp_gt, exp_lt, eq, gt, lt);
        end
      end
    end
    if (errors == 0) $display("PASS: all 256 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
